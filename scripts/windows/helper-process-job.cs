using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;

public static class HelperProcessJob
{
    public static int Main(string[] args)
    {
        try
        {
            if (args.Length != 3 && args.Length != 6) return 251;
            string commandLine = Encoding.UTF8.GetString(Convert.FromBase64String(args[1]));
            if (args.Length == 6)
            {
                int exit = PhaseZeroJob.RunTerminalProcess(args[0], commandLine, args[2], Int32.Parse(args[3]), null,
                    args[4], args[5]);
                return (int)Math.Min(unchecked((uint)exit), 249);
            }
            using (var job = new PhaseZeroJob())
            {
                uint code = job.RunInherited(args[0], commandLine, args[2]);
                var state = job.TerminateAndWait(10000);
                return state.Item2 == 0 ? (int)Math.Min(code, 249) : 250;
            }
        }
        catch { return 251; }
    }
}

public sealed partial class PhaseZeroJob
{
    [DllImport("kernel32.dll", EntryPoint = "ReadFile", SetLastError = true)]
    private static extern bool ReadReleaseByte(IntPtr handle, byte[] data, int length, out int read, IntPtr overlapped);

    // Starts an external helper CLI inside this Job with the caller's own token, environment and standard handles, and
    // waits for it to end. The Job does not restrict the CLI; it only lets the caller end every process the CLI started.
    public uint RunInherited(string executable, string commandLine, string directory)
    {
        const uint SuspendedNoWindowExtended = 0x08080004;
        const int JobListAttribute = 0x0002000D;
        const uint UseStandardHandles = 0x100;
        const uint HandleFlagInherit = 0x1;
        var handles = new[] { GetStdHandle(-10), GetStdHandle(-11), GetStdHandle(-12) };
        if (Environment.GetEnvironmentVariable("OEP_HELPER_RELEASE_BYTE") == "1")
        {
            Environment.SetEnvironmentVariable("OEP_HELPER_RELEASE_BYTE", null);
            byte[] release = new byte[1];
            int read;
            if (!ReadReleaseByte(handles[0], release, 1, out read, IntPtr.Zero) || read != 1 || release[0] != (byte)'1')
                return 251;
        }
        foreach (IntPtr handle in handles)
        {
            if (handle != IntPtr.Zero && handle != new IntPtr(-1)) SetHandleInformation(handle, HandleFlagInherit, HandleFlagInherit);
        }
        IntPtr size = IntPtr.Zero;
        InitializeProcThreadAttributeList(IntPtr.Zero, 1, 0, ref size);
        if (size == IntPtr.Zero) throw new Win32Exception();
        IntPtr list = Marshal.AllocHGlobal(size);
        IntPtr jobValue = IntPtr.Zero;
        bool initialized = false;
        ProcessInfo process;
        try
        {
            initialized = InitializeProcThreadAttributeList(list, 1, 0, ref size);
            if (!initialized) throw new Win32Exception();
            jobValue = Marshal.AllocHGlobal(IntPtr.Size);
            Marshal.WriteIntPtr(jobValue, job);
            if (!UpdateProcThreadAttribute(list, 0, new IntPtr(JobListAttribute), jobValue, new IntPtr(IntPtr.Size), IntPtr.Zero, IntPtr.Zero))
                throw new Win32Exception();
            var startup = new StartupInfoEx
            {
                Startup = new StartupInfo
                {
                    Size = (uint)Marshal.SizeOf(typeof(StartupInfoEx)), Flags = UseStandardHandles,
                    Input = handles[0], Output = handles[1], Error = handles[2],
                },
                Attributes = list,
            };
            if (!CreateProcess(executable, new StringBuilder(commandLine), IntPtr.Zero, IntPtr.Zero, true, SuspendedNoWindowExtended,
                IntPtr.Zero, directory, ref startup, out process)) throw new Win32Exception();
        }
        finally
        {
            if (initialized) DeleteProcThreadAttributeList(list);
            Marshal.FreeHGlobal(jobValue);
            Marshal.FreeHGlobal(list);
        }
        try
        {
            if (ResumeThread(process.Thread) == uint.MaxValue)
            {
                int error = Marshal.GetLastWin32Error();
                TerminateProcess(process.Process, 1);
                throw new Win32Exception(error);
            }
            WaitForSingleObject(process.Process, 0xFFFFFFFF);
            uint code;
            if (!GetExitCodeProcess(process.Process, out code)) throw new Win32Exception();
            return code;
        }
        finally
        {
            CloseHandle(process.Thread);
            CloseHandle(process.Process);
        }
    }
}
