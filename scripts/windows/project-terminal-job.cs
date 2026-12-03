using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using Microsoft.Win32.SafeHandles;

public sealed partial class PhaseZeroJob
{
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr OpenJobObject(uint access, bool inheritHandle, string name);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr OpenProcess(uint access, bool inheritHandle, uint process);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetProcessTimes(IntPtr process, out long created, out long exited, out long kernel, out long user);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool WriteFile(IntPtr file, byte[] data, uint length, out uint written, IntPtr overlapped);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool IsProcessInJob(IntPtr process, IntPtr job, out bool member);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool QueryFullProcessImageName(IntPtr process, uint flags, StringBuilder name, ref uint size);

    // The line the wrapper of an interactive terminal writes to its error stream to name the processes in its Job.
    public const string MembersLine = "OEP-TERMINAL-MEMBERS";

    private static string WriterName(string writer)
    {
        return @"Local\OEP.Writer." + Guid.ParseExact(writer, "D").ToString("D");
    }

    // Serialize startup with observation. Once the adapter revokes the permit, a zero count cannot be followed by
    // a late process creation by a wrapper that was paused or still loading the native code.
    private static T WithWriterGate<T>(string writer, Func<T> operation)
    {
        if (String.IsNullOrEmpty(writer)) return operation();
        using (var gate = new Mutex(false, WriterName(writer) + ".Launch"))
        {
            try { gate.WaitOne(); }
            catch (AbandonedMutexException) { /* The current caller now owns the gate. */ }
            try { return operation(); }
            finally { gate.ReleaseMutex(); }
        }
    }

    // The adapter revokes a permit by renaming it, and this wrapper consumes it the same way, so whichever rename comes
    // first decides whether anything may start. A consumed permit names this wrapper (PID and start time), which lets
    // the adapter find it on a machine where it cannot inspect the Job.
    private static bool ConsumeLaunchPermit(string permit)
    {
        string launch = Path.ChangeExtension(permit, ".launch");
        try { File.Move(permit, launch); }
        catch (IOException) { return false; }
        using (var self = Process.GetCurrentProcess())
            File.WriteAllText(launch, self.Id + " " + self.StartTime.ToFileTimeUtc());
        return true;
    }

    public static uint WriterMembers(string writer, bool stop)
    {
        return WithWriterGate(writer, () =>
        {
            const uint Query = 0x0004, Terminate = 0x0008;
            IntPtr handle = OpenJobObject(Query | (stop ? Terminate : 0), false, WriterName(writer));
            if (handle == IntPtr.Zero)
            {
                int error = Marshal.GetLastWin32Error();
                if (error == 2) return 0u;
                throw new Win32Exception(error);
            }
            try
            {
                uint active = WriterActiveMembers(handle);
                if (!stop || active == 0) return active;
                if (!TerminateJobObject(handle, 1))
                {
                    int error = Marshal.GetLastWin32Error();
                    if (WriterActiveMembers(handle) == 0) return 0u;
                    throw new Win32Exception(error);
                }
                var elapsed = Stopwatch.StartNew();
                while ((active = WriterActiveMembers(handle)) != 0 && elapsed.ElapsedMilliseconds < 10000)
                    Thread.Sleep(20);
                return active;
            }
            finally { CloseHandle(handle); }
        });
    }

    // Ends single processes of a writer Job and leaves the rest of the Job running: the programs an interactive terminal
    // started, without its shell. `processes` lists them as "PID:creation time", separated by commas, as the wrapper
    // reported them. A process is ended only through a handle that was first used to verify it: its creation time is the
    // reported one, so it is not a later process that received the PID, and Windows confirms that it is a member of this
    // named Job, so it is never a process OEP did not start. Returns how many were ended.
    public static uint EndWriterProcesses(string writer, string processes)
    {
        const uint Query = 0x0004, Terminate = 0x0001, QueryLimitedInformation = 0x1000;
        IntPtr handle = OpenJobObject(Query, false, WriterName(writer));
        if (handle == IntPtr.Zero)
        {
            int error = Marshal.GetLastWin32Error();
            if (error == 2) return 0u;
            throw new Win32Exception(error);
        }
        try
        {
            uint ended = 0;
            foreach (string entry in processes.Split(new[] { ',' }, StringSplitOptions.RemoveEmptyEntries))
            {
                string[] parts = entry.Split(':');
                uint id;
                long expected, created, exited, kernel, user;
                if (parts.Length != 2 || !UInt32.TryParse(parts[0], out id) || !Int64.TryParse(parts[1], out expected) || expected <= 0)
                    continue;
                IntPtr process = OpenProcess(Terminate | QueryLimitedInformation, false, id);
                if (process == IntPtr.Zero) continue;
                try
                {
                    bool member;
                    if (!GetProcessTimes(process, out created, out exited, out kernel, out user) || created != expected) continue;
                    if (!IsProcessInJob(process, handle, out member) || !member) continue;
                    if (TerminateProcess(process, 1)) ended++;
                }
                finally { CloseHandle(process); }
            }
            return ended;
        }
        finally { CloseHandle(handle); }
    }

    // The adapter asks this wrapper to end single programs of its Job by writing their list ("PID:creation time",
    // separated by commas) to a file next to the launch permit. The wrapper already runs this code and looks every
    // 100 ms, so the programs end at once; a new PowerShell process would first compile it. Each process is verified
    // exactly as in EndWriterProcesses, so the file can name nothing but members of this Job. Taking the file away is the
    // wrapper's answer: the adapter sees that the request was read. The next report shows what is left. A request that
    // is longer than the adapter ever writes (EndRequestLimit, the same number on both sides) is left where it is, so
    // the adapter does not take it for answered and ends the programs the other way.
    private const int EndRequestLimit = 4096;

    private static void EndRequested(string writer, string request)
    {
        string listed;
        try
        {
            var file = new FileInfo(request);
            if (!file.Exists || file.Length > EndRequestLimit) return;
            listed = File.ReadAllText(request);
            if (listed.Length > EndRequestLimit) return;
            File.Delete(request);
        }
        catch (IOException) { return; }
        catch (UnauthorizedAccessException) { return; }
        try { EndWriterProcesses(writer, listed); }
        catch (Win32Exception) { /* The report that follows still lists what could not be ended. */ }
    }

    private static uint WriterActiveMembers(IntPtr handle)
    {
        Accounting state;
        if (!QueryInformationJobObject(handle, 1, out state, (uint)Marshal.SizeOf(typeof(Accounting)), IntPtr.Zero))
            throw new Win32Exception();
        return state.ActiveProcesses;
    }

    private ProcessInfo StartTerminalProcess(string executable, string commandLine, string folder)
    {
        const int JobListAttribute = 0x0002000D, HandleListAttribute = 0x00020002;
        const uint ExtendedStartupInfoNoWindow = 0x08080000, UseStandardHandles = 0x100;
        IntPtr size = IntPtr.Zero;
        InitializeProcThreadAttributeList(IntPtr.Zero, 2, 0, ref size);
        if (size == IntPtr.Zero) throw new Win32Exception();
        IntPtr list = Marshal.AllocHGlobal(size);
        IntPtr values = Marshal.AllocHGlobal(4 * IntPtr.Size);
        bool initialized = false;
        try
        {
            initialized = InitializeProcThreadAttributeList(list, 2, 0, ref size);
            if (!initialized) throw new Win32Exception();
            Marshal.WriteIntPtr(values, job);
            Attribute(list, JobListAttribute, values, IntPtr.Size);
            var handles = new[] { GetStdHandle(-10), GetStdHandle(-11), GetStdHandle(-12) };
            IntPtr inherited = IntPtr.Add(values, IntPtr.Size);
            for (int i = 0; i < handles.Length; i++)
            {
                if (!SetHandleInformation(handles[i], 1, 1)) throw new Win32Exception();
                Marshal.WriteIntPtr(inherited, i * IntPtr.Size, handles[i]);
            }
            Attribute(list, HandleListAttribute, inherited, 3 * IntPtr.Size);
            var startup = new StartupInfoEx { Startup = new StartupInfo {
                Size = (uint)Marshal.SizeOf(typeof(StartupInfoEx)), Flags = UseStandardHandles,
                Input = handles[0], Output = handles[1], Error = handles[2] }, Attributes = list };
            ProcessInfo process;
            var command = new StringBuilder(commandLine);
            if (!CreateProcess(executable, command, IntPtr.Zero, IntPtr.Zero, true, ExtendedStartupInfoNoWindow,
                IntPtr.Zero, folder, ref startup, out process)) throw new Win32Exception();
            CloseHandle(process.Thread);
            return process;
        }
        finally
        {
            if (initialized) DeleteProcThreadAttributeList(list);
            Marshal.FreeHGlobal(values);
            Marshal.FreeHGlobal(list);
        }
    }

    // The Job's live processes as "PID:creation time:image name" entries in ascending PID order, separated by "|" (no
    // file name holds that character or a colon). The creation time (a Windows file time) tells a process from a later
    // one that received its PID. A process that cannot be asked is listed with time 0, which the adapter never takes for
    // a process it already knows. The name is the program's file name without its folder, empty when it is unknown.
    private string MemberIdentities()
    {
        const int ProcessIdList = 3, MoreData = 234, InvalidParameter = 87;
        const uint QueryLimitedInformation = 0x1000;
        int capacity = 64;
        for (;;)
        {
            int size = 8 + capacity * IntPtr.Size;
            IntPtr buffer = Marshal.AllocHGlobal(size);
            try
            {
                if (!QueryInformationJobObject(job, ProcessIdList, buffer, (uint)size, IntPtr.Zero))
                {
                    int error = Marshal.GetLastWin32Error();
                    if (error != MoreData) throw new Win32Exception(error);
                    capacity = Math.Max(capacity * 2, Marshal.ReadInt32(buffer) + 16);
                    continue;
                }
                int assigned = Marshal.ReadInt32(buffer), listed = Marshal.ReadInt32(buffer, 4);
                if (listed < assigned) { capacity = assigned + 16; continue; }
                var ids = new List<uint>();
                for (int index = 0; index < listed; index++)
                    ids.Add(unchecked((uint)Marshal.ReadIntPtr(buffer, 8 + index * IntPtr.Size).ToInt64()));
                ids.Sort();
                var members = new StringBuilder();
                foreach (uint id in ids)
                {
                    long created = 0, exited, kernel, user;
                    string name = "";
                    IntPtr process = OpenProcess(QueryLimitedInformation, false, id);
                    if (process == IntPtr.Zero)
                    {
                        // The process ended after the list was read.
                        if (Marshal.GetLastWin32Error() == InvalidParameter) continue;
                    }
                    else
                    {
                        try
                        {
                            if (!GetProcessTimes(process, out created, out exited, out kernel, out user)) created = 0;
                            var image = new StringBuilder(1024);
                            uint length = (uint)image.Capacity;
                            if (QueryFullProcessImageName(process, 0, image, ref length)) name = Path.GetFileName(image.ToString());
                        }
                        finally { CloseHandle(process); }
                    }
                    if (members.Length > 0) members.Append('|');
                    members.Append(id).Append(':').Append(created).Append(':').Append(name);
                }
                return members.ToString();
            }
            finally { Marshal.FreeHGlobal(buffer); }
        }
    }

    // Reports the Job's processes on the wrapper's error stream when they change, and twice a second otherwise so the
    // adapter can tell a current report from a stale one. "?" stands for a report that could not be made.
    private sealed class MemberReport
    {
        private readonly PhaseZeroJob job;
        private readonly IntPtr stream = GetStdHandle(-12);
        private readonly Stopwatch age = Stopwatch.StartNew();
        private string last;

        public MemberReport(PhaseZeroJob job) { this.job = job; }

        public void Write()
        {
            string members;
            try { members = job.MemberIdentities(); }
            catch (Win32Exception) { members = "?"; }
            if (members == last && age.ElapsedMilliseconds < 500) return;
            byte[] line = Encoding.UTF8.GetBytes(MembersLine + " " + members + "\n");
            uint written;
            WriteFile(stream, line, (uint)line.Length, out written, IntPtr.Zero);
            last = members;
            age.Restart();
        }
    }

    public static int RunTerminalWorker(string executable, string script, string folder, int ownerProcess, string stopFile,
        string writer, string permit)
    {
        // Only an interactive terminal in a writer Job reports its processes: the adapter holds the project folder for it
        // while the Job runs more than the idle shell.
        return RunTerminal(executable, "\"" + executable + "\" \"" + script + "\"", folder, ownerProcess, stopFile,
            writer, permit, !String.IsNullOrEmpty(writer)) == 0 ? 0 : 1;
    }

    public static int RunTerminalProcess(string executable, string commandLine, string folder, int ownerProcess, string stopFile,
        string writer, string permit)
    {
        return RunTerminal(executable, commandLine, folder, ownerProcess, stopFile, writer, permit, false);
    }

    private static int RunTerminal(string executable, string commandLine, string folder, int ownerProcess, string stopFile,
        string writer, string permit, bool reportMembers)
    {
        using (var owner = Process.GetProcessById(ownerProcess))
        using (var ownerExit = new EventWaitHandle(false, EventResetMode.ManualReset))
        using (var workerExit = new EventWaitHandle(false, EventResetMode.ManualReset))
        using (var job = new PhaseZeroJob(0, 0, 0, false, String.IsNullOrEmpty(writer) ? null : WriterName(writer)))
        {
            ownerExit.SafeWaitHandle = new SafeWaitHandle(owner.Handle, false);
            var worker = WithWriterGate(writer, () => owner.HasExited || File.Exists(stopFile) ||
                !String.IsNullOrEmpty(writer) && !ConsumeLaunchPermit(permit)
                ? new ProcessInfo() : job.StartTerminalProcess(executable, commandLine, folder));
            if (worker.Process == IntPtr.Zero) return 1;
            workerExit.SafeWaitHandle = new SafeWaitHandle(worker.Process, true);
            try
            {
                var exits = new WaitHandle[] { ownerExit, workerExit };
                var report = reportMembers ? new MemberReport(job) : null;
                // Only an interactive terminal takes requests to end single programs of its Job.
                string endRequest = reportMembers && !String.IsNullOrEmpty(permit) ? Path.ChangeExtension(permit, ".end") : null;
                int reason;
                do
                {
                    if (endRequest != null) EndRequested(writer, endRequest);
                    if (report != null) report.Write();
                    reason = WaitHandle.WaitAny(exits, 100);
                }
                while (reason == WaitHandle.WaitTimeout && !File.Exists(stopFile));
                uint code;
                return reason == 1 && GetExitCodeProcess(worker.Process, out code) ? unchecked((int)code) : 1;
            }
            finally { job.TerminateAndWait(-1); }
        }
    }
}
