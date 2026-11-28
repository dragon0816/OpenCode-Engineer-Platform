import assert from 'node:assert/strict';
import { ChildProcess, spawn, type ChildProcessByStdio } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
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

type Receipt = (exit: number | null, stdout?: string, stderr?: string, reason?: 'external-auth-setup-required') => void;

function probe(profile: string, provider: Provider, operation: string, receipt: Receipt) {
  const codex = provider === 'codex_cli';
  const cursor = provider === 'cursor_agent';
  const gemini = provider === 'gemini_cli';
  const credentialFile = join(profile, provider + '.credential');
  const keyFile = join(profile, provider + '.key');
  if (operation === 'version') {
    return receipt(0, cursor ? cursorVersion + '\n' : codex ? 'codex-cli 1.2.3\n' : gemini ? '1.2.3\n' : '1.2.3 (Claude Code)\n');
  }
  if (gemini && operation === 'status') {
    // The helper launcher's own answer: an API key first, then the Google credentials Gemini keeps in the profile.
    if (existsSync(keyFile)) return receipt(0, JSON.stringify({ authType: 'gemini-api-key' }) + '\n');
    if (!existsSync(credentialFile)) return receipt(1, JSON.stringify({ authType: 'none' }) + '\n');
    return receipt(0, JSON.stringify({ authType: 'oauth-personal',
      account: providerMode(profile, provider) === 'odd-account' ? 'not an address' : 'owner@example.test' }) + '\n');
  }
  if (operation === 'status') {
    const signedIn = existsSync(credentialFile);
    const exit = signedIn ? 0 : 1;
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

function cli(profile: string, provider: string, operation: string) {
  const codex = provider === 'codex_cli';
  const cursor = provider === 'cursor_agent';
  const credentialFile = join(profile, provider + '.credential');
  if (providerMode(profile, provider) === 'failure') {
    console.error('Synthetic authentication error ' + syntheticCredential);
    process.exitCode = 1;
    return;
  }
  const signIn = () => writeFileSync(credentialFile, syntheticCredential);
  if (provider === 'gemini_cli') {
    geminiSignIn(profile, signIn);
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

type Request = {
  provider: Provider;
  operation: 'inspect' | 'version' | 'status' | 'logout' | 'cli' | 'device' | 'key';
  pin: { version: string; sha256: string };
  arguments: string[];
  relay: boolean;
  input?: string;
};

export function subscriptionSupervisor(profile: string) {
  // Exercise the supervisor wire protocol without starting an OS process for each probe.
  let cliProcess: ChildProcess | undefined;
  const input = new PassThrough();
  const output = new PassThrough();
  const child = Object.assign(new ChildProcess(), {
    stdin: input,
    stdout: output,
    stderr: null,
    stdio: [input, output, null, undefined, undefined] satisfies ChildProcessByStdio<PassThrough, PassThrough, null>['stdio'],
    kill: () => cliProcess?.kill() ?? false,
  });
  const stdin = createInterface({ input: child.stdin });
  const write = (line: string) => child.stdout.write(line + '\n');
  const receipt: Receipt = (exit, stdout = '', stderr = '', reason) => write(JSON.stringify({
    exit, stdout: Buffer.from(stdout).toString('base64'), stderr: Buffer.from(stderr).toString('base64'),
    reason, members: 1, orphans: 0,
  }));
  const close = () => {
    stdin.close();
    child.stdin.destroy();
    child.stdout.once('end', () => child.emit('close', 0));
    child.stdout.end();
  };
  stdin.once('line', (line) => {
    const request = JSON.parse(line) as Request;
    const { provider, operation, relay, arguments: args } = request;
    const cursor = provider === 'cursor_agent';
    const gemini = provider === 'gemini_cli';
    const pin = { version: cursor ? cursorVersion : '1.2.3', sha256: 'a'.repeat(64) };
    if (operation === 'inspect') {
      write(JSON.stringify({ isolation: 'verified', pin, copyRoot: join(profile, 'runs') }));
      close();
      return;
    }
    assert.deepEqual(request.pin, pin);
    if (operation === 'key') {
      // The launcher stores the key in the helper's credential store; it never reaches the CLI arguments.
      assert.deepEqual(args, []);
      assert.match(request.input ?? '', /^synthetic-[a-f\d-]{36}\n$/);
      writeFileSync(join(profile, provider + '.key'), '');
      receipt(0);
      close();
      return;
    }
    const codex = provider === 'codex_cli';
    const codexConfig = ['-c', 'cli_auth_credentials_store="keyring"', '-c', 'check_for_update_on_startup=false'];
    const exact = {
      version: ['--version'],
      status: gemini ? [] : cursor ? ['status', '--format', 'json'] : codex ? [...codexConfig, 'login', 'status'] : ['auth', 'status'],
      cli: gemini ? ['--list-models', '--output-format', 'json'] : cursor ? ['login'] : codex ? [...codexConfig, 'login'] : ['auth', 'login'],
      device: [...codexConfig, 'login', '--device-auth'],
      logout: gemini ? [] : cursor ? ['logout'] : codex ? [...codexConfig, 'logout'] : ['auth', 'logout'],
    };
    assert.deepEqual(args, exact[operation]);
    assert.equal(relay, operation === 'cli' || operation === 'device');
    assert.equal(request.input, undefined);
    // Model short commands as receipts. Interactive login still exercises a real child and its pipes.
    if (!relay) {
      probe(profile, provider, operation, receipt);
      close();
      return;
    }
    const setting = providerMode(profile, provider);
    if (setting === 'old') {
      receipt(null, '', '', 'external-auth-setup-required');
      close();
      return;
    }
    if (setting === 'timeout') {
      // Model the supervisor's deadline receipt as an explicit outcome.
      receipt(null);
      close();
      return;
    }
    const proc = spawn(process.execPath, [fileURLToPath(import.meta.url), profile, provider, operation], {
      stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
    });
    cliProcess = proc;
    // Like the helper launcher, answer Gemini's question before its browser sign-in.
    if (gemini) proc.stdin.write('Y\n');
    stdin.on('close', () => { if (proc.exitCode === null) proc.kill(); });
    stdin.on('line', (command) => {
      assert.match(command, /^code:/);
      proc.stdin.write(command.slice(5) + '\n');
    });
    proc.stdin.on('error', () => {});
    for (const [stream, prefix] of [[proc.stdout, 'out:'], [proc.stderr, 'err:']] as const) {
      stream.on('data', (bytes: Buffer) => {
        for (let offset = 0; offset < bytes.length; offset += 17) {
          write(prefix + bytes.subarray(offset, offset + 17).toString('base64'));
        }
      });
    }
    proc.once('close', (exit) => {
      receipt(exit);
      close();
    });
  });
  return child;
}

if (import.meta.main) {
  const [profile, provider, operation] = process.argv.slice(2);
  cli(profile, provider, operation);
}
