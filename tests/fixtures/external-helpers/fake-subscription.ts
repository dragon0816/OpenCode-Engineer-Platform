// A synthetic helper CLI for the sign-in tests. OEP starts it directly, through a .cmd launcher on the configured path,
// with the arguments it would pass to the real CLI: node fake-subscription.ts <profile> <provider> <CLI arguments>.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import type { Provider } from '../../../apps/adapter/src/runs/external-ledger.ts';

const syntheticCredential = 'synthetic-subscription-credential-do-not-relay';
const code = 'synthetic-one-time-code#state';
const cursorVersion = '2026.11.22-e9042b2';
const cursorUrl = 'https://cursor.com/loginDeepControl?challenge=' + 'A'.repeat(43) +
  '&uuid=11111111-1111-4111-8111-111111111111&mode=login&redirectTarget=cli&supportsSelectedTeamLogin=true';

const providerMode = (profile: string, provider: string) => {
  const file = join(profile, provider + '.mode');
  return existsSync(file) ? readFileSync(file, 'utf8') : '';
};

type Receipt = (exit: number, stdout?: string, stderr?: string) => void;

function probe(profile: string, provider: Provider, operation: string, receipt: Receipt) {
  const codex = provider === 'codex_cli';
  const cursor = provider === 'cursor_agent';
  const gemini = provider === 'gemini_cli';
  const credentialFile = join(profile, provider + '.credential');
  const keyFile = join(profile, provider + '.key');
  if (operation === 'key') {
    // Codex keeps the API key itself; it reads it from stdin, never from the arguments.
    assert.equal(provider, 'codex_cli');
    assert.match(readFileSync(0, 'utf8'), /^synthetic-[a-f\d-]{36}\n$/);
    writeFileSync(keyFile, '');
    return receipt(0);
  }
  if (operation === 'version') {
    return receipt(0, cursor ? cursorVersion + '\n' : codex ? 'codex-cli 1.2.3\n' : gemini ? '1.2.3\n' : '1.2.3 (Claude Code)\n');
  }
  if (operation === 'status') {
    const signedIn = existsSync(credentialFile);
    const exit = signedIn ? 0 : 1;
    if (codex && existsSync(keyFile)) return receipt(0, '', 'Logged in using an API key\n');
    if (codex) return receipt(exit, '', signedIn ? 'Logged in using ChatGPT\n' : 'Not logged in\n');
    const mode = providerMode(profile, provider);
    if (cursor) return receipt(0, JSON.stringify({
      status: mode === 'expired' ? 'partially-authenticated' : signedIn ? 'authenticated' : 'unauthenticated',
      isAuthenticated: signedIn && mode !== 'expired', accessToken: syntheticCredential,
    }) + '\n');
    if (mode === 'text') return receipt(exit, signedIn ? 'Logged in using Claude.ai\n' : 'Not logged in\n');
    return receipt(exit, JSON.stringify({
      loggedIn: signedIn, authMethod: signedIn ? 'claude.ai' : 'none', ...(signedIn && { email: 'owner@example.test' }),
      ...(mode === 'expired' && { loginExpiresAt: '2000-01-01T00:00:00Z' }),
      accessToken: syntheticCredential,
    }) + '\n');
  }
  assert.equal(operation, 'logout');
  rmSync(credentialFile, { force: true });
  rmSync(keyFile, { force: true });
  receipt(0);
}

// Gemini CLI keeps its Google sign-in in .gemini under the owner's profile, where OEP reads it.
export function writeGeminiAccount(profile: string, account: string) {
  mkdirSync(join(profile, '.gemini'), { recursive: true });
  writeFileSync(join(profile, '.gemini', 'oauth_creds.json'), JSON.stringify({ access_token: syntheticCredential }));
  writeFileSync(join(profile, '.gemini', 'google_accounts.json'), JSON.stringify({ active: account, old: [] }));
}

function cli(profile: string, provider: string, operation: string) {
  const codex = provider === 'codex_cli';
  const cursor = provider === 'cursor_agent';
  const credentialFile = join(profile, provider + '.credential');
  const mode = providerMode(profile, provider);
  if (mode === 'failure') {
    console.error('Synthetic authentication error ' + syntheticCredential);
    process.exitCode = 1;
    return;
  }
  // Never finishes, so OEP's sign-in deadline ends it.
  if (mode === 'timeout') {
    setInterval(() => {}, 1000);
    return;
  }
  const signIn = () => writeFileSync(credentialFile, syntheticCredential);
  if (provider === 'gemini_cli') {
    geminiSignIn(profile, () => writeGeminiAccount(profile, 'owner@example.test'));
    return;
  }
  const malicious = 'https://auth.openai.com/oauth/authorize?response_type=code&state=state&access_token=' + syntheticCredential;
  console.log(malicious);
  if (operation === 'device' || cursor) {
    if (cursor) {
      console.error(cursorUrl + '&access_token=' + syntheticCredential);
      console.error(cursorUrl.replace('cursor.com', 'cursor.com.example.test'));
      console.log('Open a browser and navigate to this link: ' + cursorUrl);
      console.log('Matching code: 123 456');
    } else {
      console.log('\x1b[94mhttps://auth.openai.com/codex/device\x1b[0m');
      console.log('2. Enter this one-time code (expires in 15 minutes)');
      console.log('   \x1b[94mABCD-EFGH\x1b[0m');
    }
    const approval = join(profile, cursor ? 'approve-cursor' : 'approve-device');
    const timer = setInterval(() => {
      if (!existsSync(approval)) return;
      rmSync(approval);
      signIn();
      clearInterval(timer);
    }, 20);
    return;
  }
  if (codex) {
    const server = createServer((request, response) => {
      if (request.url !== '/auth/callback?code=synthetic') { response.writeHead(404).end(); return; }
      signIn();
      // The login must exit as soon as it responds, even if the browser pools connections.
      response.writeHead(200, { connection: 'close' }).end('Synthetic browser callback');
      server.close();
    });
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      assert.ok(address && typeof address === 'object');
      const callback = 'http://127.0.0.1:' + address.port + '/auth/callback';
      console.error('Starting local login server on ' + callback);
      console.error('https://auth.openai.com/oauth/authorize?response_type=code&state=fixture&redirect_uri=' + encodeURIComponent(callback));
    });
    return;
  }
  const info = 'https://claude.com/cai/oauth/authorize?code=true&response_type=code&state=fixture' +
    '&redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback';
  console.log('\x1b]8;;' + info + '\x1b\\Authorize\x1b]8;;\x1b\\');
  process.stdout.write('Paste code here if prompted > ');
  const lines = createInterface({ input: process.stdin });
  lines.once('line', (input) => {
    assert.equal(input, code);
    console.log(input);
    signIn();
    lines.close();
    process.stdin.destroy();
  });
}

// Gemini CLI's headless Google sign-in: it asks before opening the browser, which the launcher answers, then waits for
// the loopback callback. It also ends successfully when the sign-in did not finish ('incomplete').
function geminiSignIn(profile: string, signIn: () => void) {
  const incomplete = providerMode(profile, 'gemini_cli') === 'incomplete';
  process.stdout.write('Opening authentication page in your browser. Do you want to continue? [Y/n]: ');
  const lines = createInterface({ input: process.stdin });
  lines.once('line', (answer) => {
    assert.equal(answer, 'Y');
    lines.close();
    process.stdin.destroy();
    const server = createServer((request, response) => {
      const url = new URL(request.url ?? '/', 'http://127.0.0.1');
      if (url.pathname !== '/oauth2callback' || url.searchParams.get('state') !== 'synthetic-state' ||
          url.searchParams.get('code') !== 'synthetic') { response.writeHead(404).end(); return; }
      if (!incomplete) signIn();
      response.writeHead(200, { connection: 'close' }).end('Synthetic browser callback');
      server.close(() => console.log(JSON.stringify([{ id: 'synthetic-model' }])));
    });
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      assert.ok(address && typeof address === 'object');
      const redirect = encodeURIComponent('http://127.0.0.1:' + address.port + '/oauth2callback');
      const authorize = 'https://accounts.google.com/o/oauth2/v2/auth?redirect_uri=' + redirect +
        '&access_type=offline&scope=openid%20https%3A%2F%2Fwww.googleapis.com%2Fauth%2Fcloud-platform&state=synthetic-state' +
        '&response_type=code&client_id=synthetic.apps.googleusercontent.com';
      console.error(authorize + '&access_token=' + syntheticCredential);
      console.error(authorize.replace('accounts.google.com', 'accounts.google.com.example.test'));
      console.error('\n\nAttempting to open authentication page in your browser.\nOtherwise navigate to:\n\n' + authorize + '\n\n');
      console.error('Waiting for authentication...');
    });
  });
}

const codexConfig = ['-c', 'cli_auth_credentials_store="keyring"', '-c', 'check_for_update_on_startup=false'];
const json = (value: unknown) => JSON.stringify(value);

// Names the operation from the exact arguments OEP passes to each provider's CLI.
function operation(provider: Provider, args: string[]) {
  const exact: Record<string, string[]> = provider === 'gemini_cli' ? { version: ['--version'], cli: ['--list-models', '--output-format', 'json'] } :
    provider === 'cursor_agent' ? { version: ['--version'], status: ['status', '--format', 'json'], cli: ['login'], logout: ['logout'] } :
    provider === 'codex_cli' ? { version: ['--version'], status: [...codexConfig, 'login', 'status'], cli: [...codexConfig, 'login'],
      device: [...codexConfig, 'login', '--device-auth'], key: [...codexConfig, 'login', '--with-api-key'], logout: [...codexConfig, 'logout'] } :
    { version: ['--version'], status: ['auth', 'status'], cli: ['auth', 'login'], logout: ['auth', 'logout'] };
  const found = Object.entries(exact).find(([, value]) => json(value) === json(args));
  assert.ok(found, 'Unexpected arguments ' + json(args));
  return found[0];
}

if (import.meta.main) {
  const [profile, provider, ...args] = process.argv.slice(2) as [string, Provider, ...string[]];
  // OEP's own variables, such as its gateway credentials, never reach a helper.
  assert.equal(Object.keys(process.env).some((key) => key.toUpperCase().startsWith('OEP_')), false);
  // OEP asks a signed-in CLI whether it accepts a run's arguments: the arguments ended with --help, and for Codex the
  // run's settings with `login status`. This CLI accepts them.
  if (args.at(-1) === '--help') {
    console.log('Usage: synthetic [options]');
    process.exit(0);
  }
  if (provider === 'codex_cli' && args.length > codexConfig.length + 2 && json(args.slice(-2)) === json(['login', 'status'])) {
    console.error('Logged in using ChatGPT');
    process.exit(0);
  }
  const name = operation(provider, args);
  if (name === 'cli' || name === 'device') cli(profile, provider, name);
  else {
    probe(profile, provider, name, (exit, stdout = '', stderr = '') => {
      process.stdout.write(stdout);
      process.stderr.write(stderr);
      process.exitCode = exit;
    });
  }
}
