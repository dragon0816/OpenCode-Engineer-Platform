using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;

// The entry point of the Job helper program. OEP compiles these sources once into a program it keeps (see
// windows-job-helper.ts) and starts that program for every Job operation. Starting Windows PowerShell and compiling the
// same sources with Add-Type for each operation took seconds per command on a slow computer (field report on 1.0.43).
// The PowerShell wrappers next to these sources run the same code where the program cannot be built or started.
//
//   probe                                                          prints ProbeLine: the program can be started here
//   members <job> [terminate]                                      prints the number of processes in a writer Job
//   end <job> <processes>                                          ends single processes of a writer Job
//   command <executable> <line> <owner> <stop> <writer> <permit>   runs a command in a Job, in the current directory
//   terminal <node> <worker> <owner> <stop> <writer> <permit>      runs an interactive terminal's worker in a Job
//   helper <executable> <line> <directory> [<owner> <writer> <permit>]   runs an external helper CLI
//
// <line> is a command line as UTF-8 in Base64. "-" stands for an argument that is not given.
public static class HelperProcessJob
{
    public const string ProbeLine = "OEP-JOB-HELPER 1";

    private static string Given(string value) { return value == "-" ? null : value; }

    private static string Line(string encoded) { return Encoding.UTF8.GetString(Convert.FromBase64String(encoded)); }

    public static int Main(string[] args)
    {
        string mode = args.Length == 0 ? "" : args[0];
        try
        {
            if (mode == "probe" && args.Length == 1)
            {
                Console.Out.Write(ProbeLine + "\n");
                return 0;
            }
            if (mode == "members" && (args.Length == 2 || args.Length == 3 && args[2] == "terminate"))
            {
                Console.Out.Write(PhaseZeroJob.WriterMembers(args[1], args.Length == 3) + "\n");
                return 0;
            }
            if (mode == "end" && args.Length == 3)
            {
                Console.Out.Write(PhaseZeroJob.EndWriterProcesses(args[1], args[2]) + "\n");
                return 0;
            }
            if (mode == "command" && args.Length == 7)
                return PhaseZeroJob.RunTerminalProcess(args[1], Line(args[2]), Environment.CurrentDirectory, Int32.Parse(args[3]),
                    Given(args[4]), Given(args[5]), Given(args[6]));
            if (mode == "terminal" && args.Length == 7)
                return PhaseZeroJob.RunTerminalWorker(args[1], args[2], Environment.CurrentDirectory, Int32.Parse(args[3]),
                    Given(args[4]), Given(args[5]), Given(args[6]));
            if (mode != "helper" || args.Length != 4 && args.Length != 7) return mode == "helper" ? 251 : 1;
            string commandLine = Line(args[2]);
            if (args.Length == 7)
            {
                int exit = PhaseZeroJob.RunTerminalProcess(args[1], commandLine, args[3], Int32.Parse(args[4]), null,
                    args[5], args[6]);
                return (int)Math.Min(unchecked((uint)exit), 249);
            }
            using (var job = new PhaseZeroJob())
            {
                uint code = job.RunInherited(args[1], commandLine, args[3]);
                var state = job.TerminateAndWait(10000);
                return state.Item2 == 0 ? (int)Math.Min(code, 249) : 250;
            }
        }
        // The same answers as the PowerShell wrappers: 251 from a helper run that could not start, 1 from the others.
        catch { return mode == "helper" ? 251 : 1; }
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
