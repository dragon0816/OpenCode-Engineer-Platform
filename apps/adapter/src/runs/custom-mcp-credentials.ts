import { WebMessageError } from '../http/errors.ts';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { atRepo, pythonHelper } from '../../../launcher/src/paths.ts';

// Windows PowerShell 5.1 takes 7-10 s to start on some managed work PCs (measured on a colleague PC), so 5 s failed there.
const credentialTimeout = 20_000;

const referenceName = /^OEP_MCP_(?:[A-F0-9]{32}_[A-Z_][A-Z0-9_]{0,63}|OAUTH_[A-F0-9]{32})$/;

export const mcpOAuthCredentialName = (id: string) => `OEP_MCP_OAUTH_${id.toUpperCase()}`;

export type CredentialEnvironment = {
  readCredentials(names: string[]): Record<string, string | undefined>;
  writeCredential(name: string, value: string | null): void;
};

/** The actions that read or write Windows Credential Manager. */
const credentialManagerActions = new Set(['Read', 'ReadTargets', 'WriteTarget', 'Save']);

function run(action: 'Read' | 'ReadUser' | 'WriteUser' | 'ReadTargets' | 'WriteTarget' | 'Save' | 'Protect' | 'Unprotect', input: object) {
  // Credential Manager has no PowerShell cmdlet, so the script used to compile C# with Add-Type at every call, which
  // company antivirus flags. Those actions run on the Python OEP carries, which calls Windows directly
  // (scripts/windows/oep_credentials.py). The others use .NET classes that Windows PowerShell already has.
  const helper = pythonHelper('oep_credentials.py');
  const powershell = join(process.env.SystemRoot!, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const [file, args] = credentialManagerActions.has(action) ? [helper.file, [...helper.args, 'mcp', action]]
    : [powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'RemoteSigned',
      '-File', atRepo('scripts/windows/Invoke-OEPMcpCredentials.ps1'), '-Action', action]];
  const result = spawnSync(file, args, {
    input: JSON.stringify(input), encoding: 'utf8', windowsHide: true, timeout: credentialTimeout,
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  if (result.status !== 0) throw new WebMessageError('credential-access');
  return result.stdout;
}

export function protectMcpOAuthData(direction: 'Protect' | 'Unprotect', value: string): string {
  return run(direction, { value }).trim();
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
  else run('Save', { name, value });
}

/**
 * Removes custom MCP credentials (a plugin's settings and server values when the plugin is uninstalled). With a test or
 * injected store the store removes them; otherwise the Credential Manager entry OEP/MCP/<name> is deleted.
 */
export function deleteCustomMcpCredentials(names: readonly string[], write?: CredentialEnvironment['writeCredential']) {
  if (names.some((name) => !referenceName.test(name) || name.startsWith('OEP_MCP_OAUTH_'))) throw new WebMessageError('credential-name');
  for (const name of names) {
    if (write) write(name, null);
    else run('WriteTarget', { target: 'OEP/MCP/' + name, value: null });
  }
}

export function writeUserCredential(name: string, value: string | null) {
  run('WriteUser', { name, value });
}

export function readCustomMcpCredentials(names: string[]): Record<string, string> {
  if (names.some((name) => !referenceName.test(name))) throw new WebMessageError('credential-name');
  if (!names.length) return {};
  if (names.every((name) => name.startsWith('OEP_MCP_OAUTH_'))) return readUserCredentials(names);
  return JSON.parse(run('Read', { names }));
}

export function readUserCredentials(names: string[]): Record<string, string> {
  if (!names.length) return {};
  return JSON.parse(run('ReadUser', { names }));
}

export function windowsCredentials(targets: Readonly<Record<string, string>>, allowUserEnvironment = true): CredentialEnvironment {
  function target(name: string) {
    if (!Object.hasOwn(targets, name)) throw new WebMessageError('credential-name');
    return targets[name];
  }
  return {
    readCredentials(names) {
      const entries = names.map(name => ({ name, target: target(name) }));
      return JSON.parse(run('ReadTargets', { entries, allowUserEnvironment }));
    },
    writeCredential(name, value) {
      if (value !== null && Buffer.byteLength(value) > 2560) throw new WebMessageError('credential-value');
      run('WriteTarget', { target: target(name), value });
    },
  };
}
