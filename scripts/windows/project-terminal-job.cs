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

    public static int RunTerminalWorker(string executable, string script, string folder, int ownerProcess, string stopFile)
    {
        return RunTerminalProcess(executable, "\"" + executable + "\" \"" + script + "\"", folder, ownerProcess, stopFile) == 0 ? 0 : 1;
    }

    public static int RunTerminalProcess(string executable, string commandLine, string folder, int ownerProcess, string stopFile)
    {
        using (var owner = Process.GetProcessById(ownerProcess))
        using (var ownerExit = new EventWaitHandle(false, EventResetMode.ManualReset))
        using (var workerExit = new EventWaitHandle(false, EventResetMode.ManualReset))
        using (var job = new PhaseZeroJob())
        {
            ownerExit.SafeWaitHandle = new SafeWaitHandle(owner.Handle, false);
            if (owner.HasExited || File.Exists(stopFile)) return 1;
            var worker = job.StartTerminalProcess(executable, commandLine, folder);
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
