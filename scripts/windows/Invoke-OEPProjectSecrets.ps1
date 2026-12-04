param([Parameter(Mandatory)][ValidateSet('Read','Write','Delete','List')][string]$Action)
$ErrorActionPreference='Stop'
[Console]::InputEncoding=[Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
$inputData=[Console]::In.ReadToEnd() | ConvertFrom-Json
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;

public static class OepProjectSecrets {
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct Credential {
        public uint Flags, Type;
        public string Target, Comment;
        public System.Runtime.InteropServices.ComTypes.FILETIME Written;
        public uint Size;
        public IntPtr Blob;
        public uint Persist, AttributeCount;
        public IntPtr Attributes;
        public string Alias, User;
    }

    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CredRead(string target, uint type, uint flags, out IntPtr pointer);
    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CredWrite(ref Credential credential, uint flags);
    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CredDelete(string target, uint type, uint flags);
    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CredEnumerate(string filter, uint flags, out uint count, out IntPtr pointer);
    [DllImport("advapi32.dll")]
    private static extern void CredFree(IntPtr pointer);

    public static string Read(string target) {
        IntPtr pointer;
        if (!CredRead(target, 1, 0, out pointer)) {
            if (Marshal.GetLastWin32Error() == 1168) return null;
            throw new Win32Exception();
        }
        try {
            var credential = (Credential)Marshal.PtrToStructure(pointer, typeof(Credential));
            var bytes = new byte[credential.Size];
            try {
                Marshal.Copy(credential.Blob, bytes, 0, bytes.Length);
                return Encoding.UTF8.GetString(bytes);
            } finally { Array.Clear(bytes, 0, bytes.Length); }
        } finally { CredFree(pointer); }
    }

    public static void Write(string target, string value) {
        var bytes = Encoding.UTF8.GetBytes(value);
        var pinned = GCHandle.Alloc(bytes, GCHandleType.Pinned);
        try {
            var credential = new Credential { Type = 1, Target = target, Persist = 2,
                Blob = pinned.AddrOfPinnedObject(), Size = (uint)bytes.Length };
            if (!CredWrite(ref credential, 0)) throw new Win32Exception();
        } finally { Array.Clear(bytes, 0, bytes.Length); pinned.Free(); }
    }

    public static void Delete(string target) {
        if (!CredDelete(target, 1, 0) && Marshal.GetLastWin32Error() != 1168) throw new Win32Exception();
    }

    public static string[] List(string prefix) {
        uint count;
        IntPtr pointer;
        var targets = new List<string>();
        if (!CredEnumerate(prefix + "*", 0, out count, out pointer)) {
            if (Marshal.GetLastWin32Error() == 1168) return targets.ToArray();
            throw new Win32Exception();
        }
        try {
            for (var index = 0; index < count; index++) {
                var item = Marshal.ReadIntPtr(pointer, index * IntPtr.Size);
                var credential = (Credential)Marshal.PtrToStructure(item, typeof(Credential));
                if (credential.Type == 1 && credential.Target.StartsWith(prefix, StringComparison.Ordinal)) targets.Add(credential.Target);
            }
        } finally { CredFree(pointer); }
        return targets.ToArray();
    }
}
'@
switch ($Action) {
    'Read' { ConvertTo-Json -Compress -InputObject ([OepProjectSecrets]::Read($inputData.target)) }
    'Write' { [OepProjectSecrets]::Write($inputData.target, $inputData.value) }
    'Delete' { [OepProjectSecrets]::Delete($inputData.target) }
    'List' { ConvertTo-Json -Compress -InputObject @([OepProjectSecrets]::List($inputData.prefix)) }
}
