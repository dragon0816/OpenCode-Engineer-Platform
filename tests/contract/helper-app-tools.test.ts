// Application agent tools for Claude Code and Codex helper turns through the help bridge (Knowledge pipeline design §5, S7).
// Gemini CLI, Antigravity, Copilot and Cursor get none. Synthetic tools only; temporary folders under OEP_DATA_DIR.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { appToolGuidance, startHelperHelp, type HelperApps } from '../../apps/adapter/src/help/helper-mcp.ts';
import { cliArgs } from '../../apps/adapter/src/runs/external-cli.ts';

const calls: { name: string; args: unknown }[] = [];
const apps: HelperApps = {
  tools: [{ name: 'oep_syn_find', description: 'Finds synthetic notes.',
    inputSchema: { type: 'object', properties: { kb: { type: 'string' } }, required: ['kb'], additionalProperties: false } }],
  async run(name, args) {
    calls.push({ name, args });
    if ((args as { kb?: string }).kb !== 'alpha') throw Object.assign(new Error('refused'), { code: 'not-granted' });
    return { hits: [{ path: 'notes.txt' }] };
  },
};

function folder(label: string) {
  const root = mkdtempSync(join(resolve(process.env.OEP_DATA_DIR!), label));
  const work = join(root, 'work');
  mkdirSync(work);
  return { root, work };
}

for (const provider of ['claude_code', 'codex_cli'] as const) {
  test(provider + ' gets the granted Application tools through the bridge without a help question', async () => {
    const { root, work } = folder('helper-apps-');
    // No help bundle and a question that does not ask for help: the bridge still starts for the Application tools.
    const session = await startHelperHelp(undefined, provider, root, new AbortController().signal, work, 'Summarize the synthetic notes', apps);
    assert.ok(session);
    try {
      const args = cliArgs(provider, 'run', undefined, undefined, undefined, session.args);
      let url: string;
      let headers: Record<string, string>;
      if (provider === 'codex_cli') {
        const config = args.find(arg => arg.startsWith('mcp_servers={ oep_help='))!;
        url = /url="([^"]+)"/.exec(config)![1];
        assert.match(config, /tool_timeout_sec=80 /);
        assert.ok(args.includes('developer_instructions=' + JSON.stringify(appToolGuidance)));
        headers = { Authorization: 'Bearer ' + session.environment.OEP_HELP_MCP_TOKEN };
      } else {
        ({ url, headers } = JSON.parse(readFileSync(args[args.indexOf('--mcp-config') + 1], 'utf8')).mcpServers.oep_help);
        const settings = JSON.parse(readFileSync(args[args.indexOf('--settings') + 1], 'utf8'));
        assert.deepEqual(settings.permissions, { allow: ['mcp__oep_help__oep_syn_find'] });
        assert.equal(args[args.indexOf('--append-system-prompt') + 1], appToolGuidance);
      }
      const rpc = async (method: string, params?: unknown) => (await fetch(url, { method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json();
      const list = (await rpc('tools/list')).result.tools;
      assert.deepEqual(list.map(({ name }: { name: string }) => name), ['oep_syn_find']);
      assert.equal(list[0].annotations.readOnlyHint, true);
      const call = async (args: object) => (await rpc('tools/call', { name: 'oep_syn_find', arguments: args })).result;
      const found = await call({ kb: 'alpha' });
      assert.deepEqual(JSON.parse(found.content[0].text), { hits: [{ path: 'notes.txt' }] });
      const refused = await call({ kb: 'beta' });
      assert.equal(refused.isError, true);
      assert.deepEqual(JSON.parse(refused.content[0].text), { isError: true, error: 'not-granted' });
      assert.deepEqual(calls.slice(-2).map(({ args }) => args), [{ kb: 'alpha' }, { kb: 'beta' }]);
    } finally {
      await session.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
}

test('Gemini CLI, Antigravity, Copilot and Cursor get no Application tools, and no grants means no bridge', async () => {
  const { root, work } = folder('helper-apps-none-');
  try {
    for (const provider of ['gemini_cli', 'antigravity_cli', 'copilot_cli', 'cursor_agent'] as const) {
      assert.equal(await startHelperHelp(undefined, provider, root, new AbortController().signal, work, 'Summarize the notes', apps),
        undefined, provider);
    }
    assert.equal(await startHelperHelp(undefined, 'claude_code', root, new AbortController().signal, work, 'Summarize the notes',
      { tools: [], run: apps.run }), undefined);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
