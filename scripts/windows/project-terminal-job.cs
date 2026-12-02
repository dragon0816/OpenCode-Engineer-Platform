using System;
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

    public static int RunTerminalWorker(string executable, string script, string folder, int ownerProcess, string stopFile,
        string writer, string permit)
    {
        return RunTerminalProcess(executable, "\"" + executable + "\" \"" + script + "\"", folder, ownerProcess, stopFile,
            writer, permit) == 0 ? 0 : 1;
    }

    public static int RunTerminalProcess(string executable, string commandLine, string folder, int ownerProcess, string stopFile,
        string writer, string permit)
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
                int reason;
                do { reason = WaitHandle.WaitAny(exits, 100); }
                while (reason == WaitHandle.WaitTimeout && !File.Exists(stopFile));
                uint code;
                return reason == 1 && GetExitCodeProcess(worker.Process, out code) ? unchecked((int)code) : 1;
            }
            finally { job.TerminateAndWait(-1); }
        }
    }
}
