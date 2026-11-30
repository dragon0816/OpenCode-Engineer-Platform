import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { objectRecord } from '../opencode/tool-transport.ts';
import { HttpError } from '../http/errors.ts';

// Windows PowerShell 5.1 takes 7-10 s to start on some managed work PCs (measured on a colleague PC), so 5 s failed there.
const credentialTimeout = 20_000;

/**
 * Secure secret entry from chat (DECISIONS 2026-11-29 "Runnable command blocks and secure secret entry in chat").
 * The agent names a destination from a closed set; it can never name a file, a path or a free variable. The owner types
 * the value into a masked dialog in the paired browser, and the value goes straight to the adapter route that stores it.
 */
export type SecretDestination =
  | { kind: 'mcp'; serverId: string; field: string }
  | { kind: 'gateway-key' }
  | { kind: 'project-env'; projectId: string; name: string };
export type SecretRequestInput = { label: string; reason: string; destination: SecretDestination };
export type SecretOutcome = 'saved' | 'cancelled' | 'expired';

export const secretRequestTool = 'oep_request_secret';
export const projectSecretName = /^[A-Z][A-Z0-9_]{1,63}$/;
const projectIdPattern = /^[a-z\d][a-z\d_-]{0,79}$/;
const mcpServerId = /^[a-f0-9]{32}$/;
const mcpField = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;
// Names that change how Windows, shells, interpreters or OEP itself behave. A project secret must never override them in
// the owner's terminal sessions, so they are refused outright.
const reservedName = new RegExp('^(?:' + [
  'PATH', 'PATHEXT', 'COMSPEC', 'SYSTEMROOT', 'SYSTEMDRIVE', 'WINDIR', 'HOME', 'HOMEDRIVE', 'HOMEPATH', 'USERPROFILE', 'USERNAME',
  'USERDOMAIN', 'USERDOMAIN_ROAMINGPROFILE', 'LOGONSERVER', 'COMPUTERNAME', 'APPDATA', 'LOCALAPPDATA', 'PROGRAMDATA',
  'PROGRAMFILES.*', 'COMMONPROGRAMFILES.*', 'PUBLIC', 'ALLUSERSPROFILE', 'TEMP', 'TMP', 'OS', 'PROMPT', 'PROCESSOR_.*',
  'NUMBER_OF_PROCESSORS', 'DRIVERDATA', 'SESSIONNAME', 'PSMODULEPATH', 'PSEXECUTIONPOLICYPREFERENCE', 'POWERSHELL_.*',
  'OEP_.*', 'OPENCODE_.*', 'ELECTRON_.*', 'NODE_.*', 'NPM_CONFIG_.*', 'PYTHON.*', 'PIP_.*', 'VIRTUAL_ENV', 'CONDA_.*',
  'PERL.*', 'RUBY.*', 'GEM_.*', 'JAVA_TOOL_OPTIONS', '_JAVA_OPTIONS', 'JDK_JAVA_OPTIONS', 'CLASSPATH', 'DOTNET_.*', 'COR_.*',
  'CORECLR_.*', 'COMPLUS_.*', 'GIT_.*', 'SSH_.*', 'GNUPGHOME', 'LD_.*', 'DYLD_.*', 'SHELL', 'BASH_ENV', 'ENV', 'MSYS.*',
  'MINGW.*', 'CHERE_INVOKING', 'TERM', 'COLORTERM', '.*_PROXY', 'NO_PROXY', 'SSL_CERT_.*', 'REQUESTS_CA_BUNDLE',
  'CURL_CA_BUNDLE', 'NODE_EXTRA_CA_CERTS',
].join('|') + ')$');

export const reservedProjectSecretName = (name: string) => reservedName.test(name);
export const validProjectSecretName = (name: unknown): name is string =>
  typeof name === 'string' && projectSecretName.test(name) && !reservedName.test(name);

const text = (value: unknown, max: number) => typeof value === 'string' && value.trim().length > 0 && value.length <= max &&
  !/[\p{Cc}\p{Cf}]/u.test(value) ? value.trim().replace(/\s+/gu, ' ') : undefined;
const exact = (record: Record<string, unknown>, fields: string[]) =>
  Object.keys(record).length === fields.length && fields.every(field => Object.hasOwn(record, field));

export function parseSecretDestination(value: unknown): SecretDestination | undefined {
  const record = objectRecord(value);
  if (!record) return;
  if (record.kind === 'gateway-key' && exact(record, ['kind'])) return { kind: 'gateway-key' };
  if (record.kind === 'mcp' && exact(record, ['kind', 'serverId', 'field']) && typeof record.serverId === 'string' &&
      mcpServerId.test(record.serverId) && typeof record.field === 'string' && mcpField.test(record.field)) {
    return { kind: 'mcp', serverId: record.serverId, field: record.field };
  }
  if (record.kind === 'project-env' && exact(record, ['kind', 'projectId', 'name']) && typeof record.projectId === 'string' &&
      projectIdPattern.test(record.projectId) && validProjectSecretName(record.name)) {
    return { kind: 'project-env', projectId: record.projectId, name: record.name };
  }
}

export function parseSecretRequest(input: unknown): SecretRequestInput | undefined {
  const record = objectRecord(input);
  if (!record || !exact(record, ['label', 'reason', 'destination'])) return;
  const label = text(record.label, 80);
  const reason = text(record.reason, 300);
  const destination = parseSecretDestination(record.destination);
  if (label && reason && destination) return { label, reason, destination };
}

export const secretDestinationKey = (destination: SecretDestination) => destination.kind === 'mcp'
  ? `mcp:${destination.serverId}:${destination.field}` : destination.kind === 'project-env'
    ? `project-env:${destination.projectId}:${destination.name}` : 'gateway-key';

/** The value checks shared by every destination. Each destination still applies its own existing rules on top. */
export function secretValue(value: unknown) {
  if (typeof value !== 'string' || !value.trim() || value.length > 4096 || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new HttpError(400, 'secret-value-invalid');
  }
  return value;
}

export const secretToolDefinition = {
  name: secretRequestTool,
  description: 'Ask the owner to type a secret (token, password or key) into a masked OEP dialog. Never ask for secrets in chat. ' +
    'The result is only saved, cancelled, expired or waiting (call again with the same destination to keep waiting). ' +
    'You never receive the value.',
  properties: {
    label: { type: 'string', minLength: 1, maxLength: 80 },
    reason: { type: 'string', minLength: 1, maxLength: 300 },
    destination: { oneOf: [
      { type: 'object', additionalProperties: false, required: ['kind', 'serverId', 'field'],
        properties: { kind: { const: 'mcp' }, serverId: { type: 'string', pattern: '^[a-f0-9]{32}$' },
          field: { type: 'string', maxLength: 64 } } },
      { type: 'object', additionalProperties: false, required: ['kind'], properties: { kind: { const: 'gateway-key' } } },
      { type: 'object', additionalProperties: false, required: ['kind', 'projectId', 'name'],
        properties: { kind: { const: 'project-env' }, projectId: { type: 'string', maxLength: 80 },
          name: { type: 'string', pattern: projectSecretName.source } } },
    ] },
  },
  required: ['label', 'reason', 'destination'],
  validate: (input: unknown) => Boolean(parseSecretRequest(input)),
};

/**
 * Storage for project secrets. The production store is Windows Credential Manager; tests inject a fake through
 * startAdapter's `projectSecretStore` option so they never touch the real store.
 */
export type SecretStore = {
  read(target: string): string | undefined;
  write(target: string, value: string): void;
  remove(target: string): void;
  /** Targets that start with `prefix`. */
  list(prefix: string): string[];
};

const credentialScript = `$ErrorActionPreference='Stop'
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
`;

function credentialManager(command: string, input: object) {
  // Tests must never reach the owner's real Credential Manager; they inject a fake store instead.
  if (process.env.NODE_TEST_CONTEXT || process.platform !== 'win32') throw new HttpError(503, 'credential-access');
  const powershell = join(process.env.SystemRoot!, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const result = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', credentialScript + command], {
    input: JSON.stringify(input), encoding: 'utf8', windowsHide: true, timeout: credentialTimeout, stdio: ['pipe', 'pipe', 'ignore'],
  });
  if (result.status !== 0) throw new HttpError(503, 'credential-access');
  return result.stdout;
}

// Windows PowerShell prints nothing for ConvertTo-Json of $null, so empty output means "no value".
const jsonOutput = (output: string) => output.trim() ? JSON.parse(output) as unknown : null;

export const windowsSecretStore: SecretStore = {
  read: target => {
    const value = jsonOutput(credentialManager('ConvertTo-Json -Compress -InputObject ([OepProjectSecrets]::Read($inputData.target))', { target }));
    return typeof value === 'string' ? value : undefined;
  },
  write: (target, value) => { credentialManager('[OepProjectSecrets]::Write($inputData.target, $inputData.value)', { target, value }); },
  remove: target => { credentialManager('[OepProjectSecrets]::Delete($inputData.target)', { target }); },
  list: prefix => {
    const targets = jsonOutput(credentialManager('ConvertTo-Json -Compress -InputObject @([OepProjectSecrets]::List($inputData.prefix))', { prefix }));
    return (Array.isArray(targets) ? targets : typeof targets === 'string' ? [targets] : []).filter((target): target is string =>
      typeof target === 'string' && target.startsWith(prefix));
  },
};

export const projectSecretTarget = (projectId: string, name: string) => `OEP/PROJECT/${projectId}/${name}`;
// Generic credential blobs are limited to 2,560 bytes (CRED_MAX_CREDENTIAL_BLOB_SIZE).
const maxBlobBytes = 2560;

/**
 * Named secrets of one project, kept in Windows Credential Manager under `OEP/PROJECT/<projectId>/<NAME>`. Names are
 * listed for the owner; values are only returned by `environment`, which the owner terminal uses for that project's
 * sessions. Every value read or written is added to the runtime redaction markers.
 */
export class ProjectSecrets {
  private readonly store: SecretStore;
  private readonly marker: (value: string) => void;

  constructor(store: SecretStore = windowsSecretStore, marker: (value: string) => void = () => {}) {
    this.store = store;
    this.marker = marker;
  }

  private static check(projectId: string, name: string) {
    if (!projectIdPattern.test(projectId)) throw new HttpError(404, 'project-not-found');
    if (!validProjectSecretName(name)) throw new HttpError(400, 'project-secret-name');
  }

  save(projectId: string, name: string, value: unknown) {
    ProjectSecrets.check(projectId, name);
    const secret = secretValue(value);
    if (Buffer.byteLength(secret) > maxBlobBytes) throw new HttpError(400, 'secret-value-invalid');
    this.marker(secret);
    this.store.write(projectSecretTarget(projectId, name), secret);
  }

  names(projectId: string) {
    if (!projectIdPattern.test(projectId)) throw new HttpError(404, 'project-not-found');
    const prefix = projectSecretTarget(projectId, '');
    return this.store.list(prefix).map(target => target.slice(prefix.length)).filter(validProjectSecretName).sort();
  }

  remove(projectId: string, name: string) {
    ProjectSecrets.check(projectId, name);
    this.store.remove(projectSecretTarget(projectId, name));
  }

  /** Name → value for one project's terminal sessions. Internal only: never sent to a browser, the model or a log. */
  environment(projectId: string): Record<string, string> {
    const values: Record<string, string> = {};
    for (const name of this.names(projectId)) {
      const value = this.store.read(projectSecretTarget(projectId, name));
      if (!value) continue;
      this.marker(value);
      values[name] = value;
    }
    return values;
  }
}

let defaultSecrets: ProjectSecrets | undefined;
/** Registers the adapter's project secrets so `projectSecretEnvironment` reads the same store and redaction markers. */
export function useProjectSecrets(secrets: ProjectSecrets) { defaultSecrets = secrets; }
/** The name → value map for one project's owner terminal sessions (the owner terminal sets these variables). */
export function projectSecretEnvironment(projectId: string): Record<string, string> {
  return (defaultSecrets ??= new ProjectSecrets()).environment(projectId);
}
