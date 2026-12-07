import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const [provider, ...flags] = process.argv.slice(2);
const claude = provider === 'claude_code';
const emit = value => console.log(JSON.stringify(value));
if (flags.includes('--version')) console.log(claude ? '1.2.3 (Claude Code)' : 'codex-cli 1.2.3');
else if (flags.includes('--help')) console.log('Usage: synthetic [options]');
else if (flags.includes('status')) console.log(claude ? '{"loggedIn":true,"authMethod":"api_key"}' : 'Logged in using ChatGPT');
else {
  // OEP appends how to reach the bound project: the helper reads the real folder and keeps its drafts in the work folder.
  const [task, access = ''] = readFileSync(0, 'utf8').split('\n\nOEP project access\n');
  const projectRoot = access.match(/^Project folder \(read it directly; never change files there\): (.+)$/m)?.[1];
  const project = name => join(projectRoot, name);
  const resume = flags.indexOf(claude ? '--resume' : 'resume');
  const id = resume === -1 ? randomUUID() : flags[resume + 1];
  // What the helper received, so tests can check the conversation handed over to it.
  appendFileSync(join(process.env.USERPROFILE, 'prompts.jsonl'), JSON.stringify({ task, resume: resume === -1 ? undefined : id }) + '\n');
  if (task === 'Create draft' || task === 'Review draft') {
    assert.equal(flags.includes('--ephemeral') || flags.includes('--no-session-persistence'), false);
    if (claude) assert.ok(flags.includes('stream-json') && flags.includes('--include-partial-messages'));
  }
  if (task === 'Create draft') {
    assert.equal(resume, -1);
    // The project is read in place: nothing of it is copied into the work folder.
    assert.equal(existsSync('unchanged.txt'), false);
    writeFileSync(join(process.env.USERPROFILE, 'working.json'), JSON.stringify({
      cwd: process.cwd(), inode: String(statSync(project('unchanged.txt'), { bigint: true }).ino),
    }));
    writeFileSync('draft.txt', 'Pending draft');
  } else if (task === 'Review draft') {
    assert.notEqual(resume, -1);
    const original = JSON.parse(readFileSync(join(process.env.USERPROFILE, 'working.json'), 'utf8'));
    assert.equal(process.cwd(), original.cwd);
    assert.equal(String(statSync(project('unchanged.txt'), { bigint: true }).ino), original.inode);
    assert.equal(readFileSync('draft.txt', 'utf8'), 'Pending draft');
    assert.equal(readFileSync(project('changed.txt'), 'utf8'), 'New original');
    assert.equal(readFileSync(project('added.txt'), 'utf8'), 'Added original');
    assert.equal(existsSync(project('deleted.txt')), false);
    for (const name of ['changed.txt', 'added.txt', 'unchanged.txt']) assert.equal(existsSync(name), false, name);
    writeFileSync('draft.txt', 'Updated draft');
  }
  if (task === 'Report quota') {
    // The helper's plan is used up: each CLI says so in its own protocol and leaves with an error.
    if (claude) {
      emit({ type: 'system', subtype: 'init', session_id: id });
      emit({ type: 'result', subtype: 'success', is_error: true, session_id: id, result: 'Claude AI usage limit reached|1767225600' });
    } else {
      emit({ type: 'thread.started', thread_id: id });
      emit({ type: 'turn.started' });
      emit({ type: 'error', message: "You've hit your usage limit. Try again in 3 days." });
      emit({ type: 'turn.failed', error: { message: "You've hit your usage limit. Try again in 3 days." } });
    }
    process.exit(1);
  }
  if (claude) {
    emit({ type: 'system', subtype: 'init', session_id: id });
    if (task === 'Review draft') {
      emit({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Looking up a source.' } } });
      emit({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'WebSearch', input: { query: 'Synthetic research' } }] } });
      emit({ type: 'user', message: { content: [{ type: 'tool_result', content: 'https://example.test/raw ' + 'x'.repeat(250_000) }] } });
      emit({ type: 'stream_event', parent_tool_use_id: 'web-search',
        event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'https://example.test/raw' } } });
      emit({ type: 'stream_event', event: { type: 'message_start' } });
    }
    emit({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Synthetic partial' } } });
  } else {
    emit({ type: 'thread.started', thread_id: id });
    emit({ type: 'turn.started' });
    if (task === 'Review draft') {
      emit({ type: 'item.completed', item: { id: 'intro', type: 'agent_message', text: 'Looking up a source.' } });
      emit({ type: 'item.completed', item: { id: 'search', type: 'web_search', query: 'Synthetic research', url: 'https://example.test/raw' } });
    }
    emit({ type: 'item.updated', item: { id: 'message', type: 'agent_message', text: 'Synthetic partial' } });
  }
  const ms = task === 'Review draft' ? 900 : Number(task);
  if (ms) await delay(ms);
  if (task === 'Verify process identity') {
    const checked = join(process.env.USERPROFILE, 'process-identity-checked');
    while (!existsSync(checked)) await delay(50);
  }
  const reply = task === 'Review draft' ? 'Synthetic reply with a finding. [Source](https://example.test/source)' : 'Synthetic reply';
  if (claude) emit({ type: 'result', subtype: 'success', is_error: false, session_id: id, result: reply });
  else {
    emit({ type: 'item.completed', item: { id: 'message', type: 'agent_message', text: reply } });
    emit({ type: 'turn.completed' });
  }
}
