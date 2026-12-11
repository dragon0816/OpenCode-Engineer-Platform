import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { configuredPathVariable, directExternalHelpers } from '../../../apps/adapter/src/runs/external-direct.ts';
import type { CredentialEnvironment } from '../../../apps/adapter/src/runs/custom-mcp-credentials.ts';
import { helpers, type Provider } from '../../../apps/adapter/src/runs/external-ledger.ts';
import { writeGeminiAccount } from './fake-subscription.ts';

const fakeCli = fileURLToPath(new URL('./fake-subscription.ts', import.meta.url));

// Synthetic helper CLIs for the sign-in tests. Each provider gets a .cmd launcher, like the ones npm installs, on its
// configured path. OEP runs it directly with the owner environment below and never searches the test computer.
export function syntheticHelperEnvironment(profile: string, script: string, extra: (provider: Provider) => string[] = () => []) {
  const bin = join(profile, 'bin');
  mkdirSync(bin, { recursive: true });
  const windows = process.env.SystemRoot!;
  const environment: NodeJS.ProcessEnv = {
    SystemRoot: windows, PATH: join(windows, 'System32'), USERPROFILE: profile, APPDATA: join(profile, 'roaming'),
    LOCALAPPDATA: join(profile, 'local'), TEMP: profile, TMP: profile,
    // OEP's own variables stay with OEP. The fake CLIs fail if one reaches them.
    OEP_LITELLM_SYNTHETIC_KEY: 'synthetic-oep-service-variable',
  };
  for (const provider of Object.keys(helpers) as Provider[]) {
    const launcher = join(bin, provider + '.cmd');
    writeFileSync(launcher, `@"${process.execPath}" --disable-warning=ExperimentalWarning "${script}" ${extra(provider).map((value) => `"${value}"`).join(' ')} %*\r\n`);
    environment[configuredPathVariable[provider]] = launcher;
  }
  return environment;
}

export function subscriptionHelper(_root: string, profile: string, loginTimeoutMs = 15_000, { geminiKeys = false } = {}) {
  mkdirSync(profile);
  const environment = syntheticHelperEnvironment(profile, fakeCli, (provider) => [profile, provider]);
  // The installed OEP keeps a Gemini API key in Windows Credential Manager; with geminiKeys the tests keep it in memory.
  const stored = new Map<string, string>();
  const geminiCredentials: CredentialEnvironment = {
    readCredentials: (names) => Object.fromEntries(names.map((name) => [name, stored.get(name)])),
    writeCredential: (name, value) => { if (value === null) stored.delete(name); else stored.set(name, value); },
  };
  return {
    launcher: directExternalHelpers({ environment, search: false, loginTimeoutMs, ...(geminiKeys && { geminiCredentials }) }),
    environment,
    mode: (provider: Provider, value: string) => {
      writeFileSync(join(profile, provider + '.mode'), value);
      if (provider === 'gemini_cli' && value === 'odd-account') writeGeminiAccount(profile, 'not an address');
      if (provider === 'gemini_cli' && !value) rmSync(join(profile, 'gemini_cli.mode'), { force: true });
    },
    approveDevice: () => writeFileSync(join(profile, 'approve-device'), ''),
    approveCursor: () => writeFileSync(join(profile, 'approve-cursor'), ''),
    syntheticCredential: 'synthetic-subscription-credential-do-not-relay',
    code: 'synthetic-one-time-code#state',
  };
}
