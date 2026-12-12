import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { configuredPathVariable, directExternalHelpers, type DirectHelperOptions } from '../../../apps/adapter/src/runs/external-direct.ts';
import type { CliReceipt, ExternalLauncher } from '../../../apps/adapter/src/runs/external-executor.ts';
import { helpers, type Provider } from '../../../apps/adapter/src/runs/external-ledger.ts';
import type { CredentialEnvironment } from '../../../apps/adapter/src/runs/custom-mcp-credentials.ts';

const fakeCli = fileURLToPath(new URL('./fake-cli.mjs', import.meta.url));

// Runs the real direct launcher against fake-cli.mjs. Each provider's CLI is a .cmd launcher, like the ones npm installs,
// on its configured path; fake.mode() rewrites the launchers. The launcher never searches the test computer.
export function directCliFixture(root: string, geminiCredentials?: CredentialEnvironment,
  options?: Pick<DirectHelperOptions, 'loginTimeoutMs' | 'antigravityProbeMs'>) {
  const profile = join(root, 'owner-profile');
  const bin = join(profile, 'bin');
  mkdirSync(bin, { recursive: true });
  const windows = process.env.SystemRoot!;
  const environment: NodeJS.ProcessEnv = {
    SystemRoot: windows, PATH: join(windows, 'System32'), USERPROFILE: profile, APPDATA: join(profile, 'roaming'),
    LOCALAPPDATA: join(profile, 'local'), TEMP: profile, TMP: profile,
    // OEP's own variables never reach a helper; fake-cli.mjs fails if one does.
    OEP_LITELLM_SYNTHETIC_KEY: 'synthetic-oep-service-variable', NODE_OPTIONS: '--synthetic-invalid-node-option',
    SYNTHETIC_OWNER_SETTING: 'visible as in a terminal',
  };
  const launcher = (provider: Provider) => join(bin, provider + '.cmd');
  const geminiAccount = (signedIn: boolean) => {
    rmSync(join(profile, '.gemini'), { recursive: true, force: true });
    if (!signedIn) return;
    mkdirSync(join(profile, '.gemini'));
    writeFileSync(join(profile, '.gemini', 'oauth_creds.json'), '{"access_token":"synthetic"}');
    writeFileSync(join(profile, '.gemini', 'google_accounts.json'), '{"active":"synthetic@example.test","old":[]}');
  };
  const mode = (value: string) => {
    for (const provider of Object.keys(helpers) as Provider[]) {
      if (value === 'missing') rmSync(launcher(provider), { force: true });
      else writeFileSync(launcher(provider), `@"${process.execPath}" "${fakeCli}" ${provider} ${value} %*\r\n`);
      environment[configuredPathVariable[provider]] = launcher(provider);
    }
    geminiAccount(value !== 'signed-out' && value !== 'missing');
  };
  mode('normal');
  const expectGeminiKey = (key: string) => {
    environment.SYNTHETIC_GEMINI_KEY_DIGEST = createHash('sha256').update(key).digest('hex');
    const system = join(root, 'synthetic-gemini-system.json');
    writeFileSync(system, '{"security":{"auth":{"enforcedType":"gemini-api-key"}}}');
    environment.GEMINI_CLI_SYSTEM_SETTINGS_PATH = system;
    writeFileSync(join(profile, '.gemini', 'settings.json'), '{"security":{"auth":{"selectedType":"oauth-personal"}}}');
  };
  // The sign-in console runs without a window, so tests leave nothing open on the desktop.
  const direct = directExternalHelpers({ root, environment, search: false, geminiCredentials, hiddenSignInConsole: true, ...options });
  const receipts: CliReceipt[] = [];
  const probes: { provider: Provider; args: string[] }[] = [];
  let launches = 0;
  // Counts released runs and keeps their receipts, so tests can tell whether a CLI was started.
  const counted: ExternalLauncher = {
    async connect(provider, signal) {
      const cli = await direct.connect(provider, signal);
      if (!('probe' in cli)) return cli;
      return { ...cli,
        probe: (args, stop) => {
          probes.push({ provider, args });
          return cli.probe(args, stop);
        },
        run: async (args, copy, stop, release, timeoutMs, streaming) => {
          const receipt = await cli.run(args, copy, stop, async () => { await release(); launches++; }, timeoutMs, streaming);
          receipts.push(receipt);
          return receipt;
        },
      };
    },
  };
  // fake-cli.mjs records who ran it and where, as the owner's terminal would show.
  const runs = () => {
    try {
      return readFileSync(join(profile, 'runs.jsonl'), 'utf8').trim().split('\n').filter(Boolean)
        .map((line) => JSON.parse(line) as { provider: Provider; user: string; cwd: string; ownerSetting?: string });
    } catch { return []; }
  };
  return { launcher: counted, environment, receipts, probes, runs, mode, expectGeminiKey, launches: () => launches };
}

// A process that ended can no longer be signalled.
export function processGone(pid: number) {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) { return (error as NodeJS.ErrnoException).code === 'ESRCH'; }
}
