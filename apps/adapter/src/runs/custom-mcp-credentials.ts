import { WebMessageError } from '../http/errors.ts';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

// Windows PowerShell 5.1 takes 7-10 s to start on some managed work PCs (measured on a colleague PC), so 5 s failed there.
const credentialTimeout = 20_000;

const referenceName = /^OEP_MCP_(?:[A-F0-9]{32}_[A-Z_][A-Z0-9_]{0,63}|OAUTH_[A-F0-9]{32})$/;

export const mcpOAuthCredentialName = (id: string) => `OEP_MCP_OAUTH_${id.toUpperCase()}`;

export type CredentialEnvironment = {
  readCredentials(names: string[]): Record<string, string | undefined>;
  writeCredential(name: string, value: string | null): void;
};

function run(script: string, input: object) {
  const powershell = join(process.env.SystemRoot!, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const result = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', script], {
    input: JSON.stringify(input), encoding: 'utf8', windowsHide: true, timeout: credentialTimeout,
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  if (result.status !== 0) throw new WebMessageError('credential-access');
  return result.stdout;
}

const readInput = "$ErrorActionPreference='Stop'; [Console]::InputEncoding=[Text.UTF8Encoding]::new($false); $inputData=[Console]::In.ReadToEnd() | ConvertFrom-Json; ";

const credentialManager = readInput + `
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;

public static class OepMcpCredentials {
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
            if (credential.Size == 0) return "";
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
}
'@
`;

export function protectMcpOAuthData(direction: 'Protect' | 'Unprotect', value: string): string {
  return run(readInput + 'Add-Type -AssemblyName System.Security; ' +
    `$bytes=[Security.Cryptography.ProtectedData]::${direction}([Convert]::FromBase64String($inputData.value), $null, ` +
    '[Security.Cryptography.DataProtectionScope]::CurrentUser); [Convert]::ToBase64String($bytes)', { value }).trim();
}

export function configuredCustomMcpCredentials(names: string[], read?: CredentialEnvironment['readCredentials']): Set<string> {
  if (names.some((name) => !referenceName.test(name))) throw new WebMessageError('credential-name');
  if (!names.length) return new Set();
  const values = (read ?? readCustomMcpCredentials)(names);
  return new Set(names.filter((name) => Boolean(values[name])));
}

export function saveCustomMcpCredential(name: string, value: unknown, write?: CredentialEnvironment['writeCredential']) {
  if (!referenceName.test(name) || typeof value !== 'string' || !value || value.length > 4096 ||
      /[\u0000-\u001f\u007f]/.test(value) || !value.trim()) throw new WebMessageError('credential-value');
  const oauth = name.startsWith('OEP_MCP_OAUTH_');
  if (!oauth && Buffer.byteLength(value) > 2560) throw new WebMessageError('mcp-credential-size');
  if (write || oauth) (write ?? writeUserCredential)(name, value);
  else run(credentialManager + "[OepMcpCredentials]::Write(('OEP/MCP/' + $inputData.name), $inputData.value)", { name, value });
}

export function writeUserCredential(name: string, value: string | null) {
  run(readInput + "[Environment]::SetEnvironmentVariable($inputData.name,$inputData.value,'User')", { name, value });
}

export function readCustomMcpCredentials(names: string[]): Record<string, string> {
  if (names.some((name) => !referenceName.test(name))) throw new WebMessageError('credential-name');
  if (!names.length) return {};
  if (names.every((name) => name.startsWith('OEP_MCP_OAUTH_'))) return readUserCredentials(names);
  const script = credentialManager + "$values=@{}; foreach ($name in $inputData.names) { " +
    "$value=if ($name -notlike 'OEP_MCP_OAUTH_*') { [OepMcpCredentials]::Read(('OEP/MCP/' + $name)) }; " +
    "if (!$value) { $value=[Environment]::GetEnvironmentVariable($name,'User') }; " +
    'if ($value) { $values[$name]=$value } }; $values | ConvertTo-Json -Compress';
  return JSON.parse(run(script, { names }));
}

export function readUserCredentials(names: string[]): Record<string, string> {
  if (!names.length) return {};
  const script = readInput + "[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); $values=@{}; foreach ($name in $inputData.names) { $value=[Environment]::GetEnvironmentVariable($name,'User'); if ($value) { $values[$name]=$value } }; $values | ConvertTo-Json -Compress";
  return JSON.parse(run(script, { names }));
}

export function windowsCredentials(targets: Readonly<Record<string, string>>, allowUserEnvironment = true): CredentialEnvironment {
  function target(name: string) {
    if (!Object.hasOwn(targets, name)) throw new WebMessageError('credential-name');
    return targets[name];
  }
  return {
    readCredentials(names) {
      const entries = names.map(name => ({ name, target: target(name) }));
      const script = credentialManager + '$values=@{}; foreach ($entry in $inputData.entries) { ' +
        '$value=[OepMcpCredentials]::Read($entry.target); ' +
        (allowUserEnvironment ? "if ($null -eq $value) { $value=[Environment]::GetEnvironmentVariable($entry.name,'User') }; " : '') +
        'if ($null -ne $value) { $values[$entry.name]=$value } }; $values | ConvertTo-Json -Compress';
      return JSON.parse(run(script, { entries }));
    },
    writeCredential(name, value) {
      if (value !== null && Buffer.byteLength(value) > 2560) throw new WebMessageError('credential-value');
      const method = value === null ? 'Delete($inputData.target)' : 'Write($inputData.target, $inputData.value)';
      run(credentialManager + '[OepMcpCredentials]::' + method, { target: target(name), value });
    },
  };
}
