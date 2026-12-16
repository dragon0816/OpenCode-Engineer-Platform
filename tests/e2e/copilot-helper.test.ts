import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { startAdapter } from '../../apps/adapter/src/main.ts';
import { ExternalExecutor } from '../../apps/adapter/src/runs/external-executor.ts';
import { verifiedExternalOutput } from '../../apps/adapter/src/runs/external-copy.ts';
import { canonicalWorkspaceDirectory } from '../../apps/adapter/src/runs/workspace.ts';
import type { RunRecord } from '../../packages/contracts/src/run.ts';
import { until } from '../../scripts/phase0/probe-http.ts';
import { directCliFixture } from '../fixtures/external-helpers/direct-cli.ts';
import { helperAdapterRuntime } from '../fixtures/external-helpers/memory-cli.ts';
import { guardedFixtureDirectory } from '../project-test-directory.ts';
import { dataDirectory } from './test-data.ts';
import { webAPI } from './web-api.ts';

const provider = 'copilot_cli';
const settings = '/api/settings/external-helpers';
// What the fake Copilot CLI prints next to its errors and sign-in links: none of it may reach OEP's records or replies.
const noPrivateData = (text: string) => assert.doesNotMatch(text, /synthetic-copilot-state|github_pat_synthetic|access_token/);

test('Copilot signs in with its own GitHub flows in an OEP profile, runs turns on the working copy and reads projects read-only', {
  skip: process.platform !== 'win32', timeout: 180_000,
}, async () => {
  const root = dataDirectory();
  const fake = directCliFixture(root);
  // The owner's own GitHub and Copilot settings stay out of the helper (fake-copilot.mjs fails if one arrives).
  Object.assign(fake.environment, { GH_TOKEN: 'synthetic-owner-gh-token', GITHUB_TOKEN: 'synthetic-owner-github-token',
    COPILOT_GITHUB_TOKEN: 'synthetic-owner-copilot-token', COPILOT_PROVIDER_BASE_URL: 'https://models.example.test',
    COPILOT_MODEL: 'synthetic-owner-model', GITHUB_COPILOT_PROMPT_MODE_REPO_HOOKS: 'true', GH_HOST: 'github.example.test' });
  const executor = new ExternalExecutor(root, fake.launcher);
  const adapter = await startAdapter(root, helperAdapterRuntime(root), () => {}, true, undefined, undefined, { executor });
  const approval = join(fake.environment.USERPROFILE!, 'approve-copilot');
  const profiles = () => readdirSync(root).filter(name => name.startsWith('copilot-profile') && name !== 'copilot-profile-id');
  const project = canonicalWorkspaceDirectory(guardedFixtureDirectory('oep-copilot-project-'));
  writeFileSync(join(project, 'notes.txt'), 'Synthetic project notes\n');
  try {
    const api = await webAPI(adapter.pairURL());
    const json = async (response: Response, code = 200) => {
      const text = await response.text();
      noPrivateData(text);
      assert.equal(response.status, code, text);
      return JSON.parse(text);
    };
    const signIn = async (action: 'cli' | 'device', check: (prompt: { url?: string; deviceCode?: string }) => void) => {
      rmSync(approval, { force: true });
      const exchange = randomUUID();
      const result = api.post(settings + '/auth', { provider, action, exchange });
      const prompt = await until(async () => {
        const next = await json(await api.post(settings + '/auth/prompt', { action: 'poll', exchange }));
        return next.url ? next : undefined;
      }, 30_000);
      check(prompt);
      writeFileSync(approval, 'allow');
      return json(await result);
    };

    const signedOut = await json(await api.post(settings + '/recheck', { provider }));
    assert.equal(signedOut.installation, 'detected');
    assert.equal(signedOut.version, '1.0.119');
    assert.equal(signedOut.login, 'signedOut');
    assert.equal(existsSync(join(fake.environment.USERPROFILE!, '.copilot')), false, "the owner's ~/.copilot is never created");

    // Device code: OEP shows GitHub's page and the code Copilot printed.
    const device = await signIn('device', prompt => assert.deepEqual(prompt, { url: 'https://github.com/login/device', deviceCode: 'ABCD-1234' }));
    assert.equal(device.login, 'signedIn');
    assert.equal(device.account, 'synthetic-owner');
    const [first] = profiles();
    assert.equal(first, 'copilot-profile');
    assert.ok(existsSync(join(root, first, 'home', 'config.json')));

    // Signing out starts a new OEP Copilot profile and removes the old one.
    assert.equal((await json(await api.post(settings + '/auth', { provider, action: 'logout' }))).login, 'signedOut');
    assert.equal(existsSync(join(root, first)), false);

    // Browser: OEP shows only the GitHub authorization link with a loopback callback, never another link Copilot prints.
    const browser = await signIn('cli', prompt => {
      const url = new URL(prompt.url!);
      assert.equal(url.origin + url.pathname, 'https://github.com/login/oauth/authorize');
      assert.equal(url.searchParams.get('redirect_uri'), 'http://127.0.0.1:54321/callback');
      assert.equal(prompt.deviceCode, undefined);
    });
    assert.equal(browser.login, 'signedIn');
    assert.equal((await json(await api.post(settings + '/auth', { provider, action: 'logout' }))).login, 'signedOut');

    // A token: a classic token fails, a fine-grained token signs in. The token never comes back.
    assert.equal((await json(await api.post(settings + '/auth', { provider, action: 'key', key: 'ghp_synthetic0123456789' }), 409))
      .errorDetail.code, 'external-auth-failed');
    const keyed = await json(await api.post(settings + '/auth', { provider, action: 'key', key: 'github_pat_synthetic0123456789' }));
    assert.equal(keyed.login, 'signedIn');

    const configured = (await json(await api.get(settings))).find((setting: { provider: string }) => setting.provider === provider);
    assert.equal(configured.enabled, false, 'Copilot is off until the owner turns it on');
    await json(await api.post(settings, { provider, revision: configured.revision, enabled: true }));
    const session = async (name: string, projectFolder?: object) => {
      const { revision } = await json(await api.get('/api/agents'));
      const { agent } = await json(await api.post('/api/agents', { revision, name, modelSource: provider,
        ...(projectFolder && { projectFolder }) }), 201);
      const workspace = agent.workspaces.find(({ isDefault }: { isDefault: boolean }) => isDefault).id;
      const sessions = '/api/agents/' + agent.id + '/workspaces/' + workspace + '/sessions';
      const { id } = await json(await api.post(sessions, {}), 201);
      return sessions + '/' + id;
    };
    using ledger = new DatabaseSync(join(root, 'web.sqlite'), { readOnly: true });
    const read = ledger.prepare('SELECT record FROM runs WHERE id=?');
    const turn = async (route: string, task: string) => {
      const id = randomUUID();
      await json(await api.post(route + '/turns', { id, text: 'Synthetic owner task ' + task, attachments: [], workbook: false }), 202);
      return until(async () => {
        const record = read.get(id)?.record;
        if (typeof record !== 'string') return;
        noPrivateData(record);
        const run = JSON.parse(record) as RunRecord;
        if (['verified', 'failed', 'cancelled', 'indeterminate'].includes(run.state)) return run;
      }, 60_000);
    };

    const plain = await session('Synthetic Copilot assistant');
    const reply = await turn(plain, 'reply');
    assert.equal(reply.state, 'verified', JSON.stringify(reply.external?.issue));
    assert.equal(reply.external?.reply, 'OK');
    assert.equal(reply.external?.helperSession, undefined, 'each Copilot turn starts a new session');
    const edit = await turn(plain, 'edit copy');
    assert.equal(edit.state, 'verified', JSON.stringify(edit.external?.issue));
    const { copyDirectory, manifestSha256 } = edit.external!;
    assert.ok(copyDirectory && manifestSha256);
    assert.equal(verifiedExternalOutput(copyDirectory, manifestSha256, 0)?.data.toString(), 'Synthetic added file');

    // A project turn reads the bound folder in place and cannot change it.
    const bound = await session('Synthetic Copilot project assistant', { path: project, confirm: true });
    const projectTurn = await turn(bound, 'read project');
    assert.equal(projectTurn.state, 'verified', JSON.stringify(projectTurn.external?.issue));
    assert.equal(projectTurn.external?.reply, 'Synthetic project: Synthetic project notes');
    const runs = readFileSync(join(root, profiles()[0], 'home', 'fixture-events.jsonl'), 'utf8').trim().split('\n')
      .map(line => JSON.parse(line)).filter(entry => entry.type === 'run');
    assert.deepEqual(runs.map(entry => entry.project), [false, false, true]);
    assert.deepEqual(runs[2].folders, [project]);
    assert.equal(readFileSync(join(project, 'notes.txt'), 'utf8'), 'Synthetic project notes\n');

    // A project whose Skills or agents Copilot would load as trusted settings is refused before Copilot starts.
    const skillsProject = canonicalWorkspaceDirectory(guardedFixtureDirectory('oep-copilot-skills-'));
    mkdirSync(join(skillsProject, '.github', 'skills', 'synthetic'), { recursive: true });
    writeFileSync(join(skillsProject, '.github', 'skills', 'synthetic', 'SKILL.md'), '---\nname: synthetic\n---\nSynthetic skill\n');
    const refused = await turn(await session('Synthetic Copilot skills project', { path: skillsProject, confirm: true }), 'read project');
    assert.equal(refused.state, 'failed');
    assert.equal(refused.external?.issue?.code, 'external-copilot-project-config');

    // No Copilot entitlement: the turn says so plainly.
    const denied = await turn(plain, 'no entitlement');
    assert.equal(denied.state, 'failed');
    assert.equal(denied.external?.issue?.code, 'external-cli-copilot-access');
    assert.equal((await json(await api.post(settings + '/recheck', { provider }))).login, 'signedIn');

    // A token GitHub no longer accepts: the turn asks for a new sign-in and the status follows.
    // A new conversation, so the earlier turns handed to Copilot do not carry the task above.
    const expired = await turn(await session('Synthetic Copilot assistant again'), 'reports sign-in');
    assert.equal(expired.state, 'failed');
    assert.equal(expired.external?.issue?.code, 'external-cli-sign-in');
    assert.equal(executor.status(provider).login, 'signedOut');
    noPrivateData(readFileSync(join(root, 'web-turns.jsonl'), 'utf8'));
  } finally {
    await adapter.close();
  }
});
