import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../../apps/web/src/app.js', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const start = source.indexOf("prompt.addEventListener('keydown', (event) => {\n  if (event.key !== 'Enter'");
const end = source.indexOf('async function takeBackWaiting', start);

test('the composer leaves Enter, Tab, Esc and Alt+Up to an active IME', () => {
  const handlers: ((event: object) => void)[] = [];
  const actions: string[] = [];
  const send = { disabled: true };
  const running = { disabled: false, hidden: false };
  const prompt = { value: 'Synthetic draft', addEventListener: (_event: string, handler: typeof handlers[number]) => handlers.push(handler) };
  runInNewContext(source.slice(start, end), {
    prompt, send, sendWhileRunning: running, sendMode: {}, current: { state: {} },
    cancelTurn: { hidden: false, disabled: false, click: () => actions.push('stop') },
    find: (id: string) => id === 'composer' ? { requestSubmit: () => actions.push('submit') } : { hidden: true },
    waitingRouted: () => [{ decision: 'queue' }], takeBackWaiting: () => actions.push('recall'),
  });
  assert.ok(handlers.length);
  for (const [key, value] of [['Enter', 'text'], ['Tab', 'text'], ['Escape', 'text'], ['ArrowUp', '']] as const) {
    prompt.value = value;
    for (const guard of [{ isComposing: true, keyCode: 0 }, { isComposing: false, keyCode: 229 }]) {
      for (const handle of handlers) handle({ key, altKey: key === 'ArrowUp', ...guard, preventDefault: () => actions.push('handled') });
    }
  }
  assert.deepEqual(actions, []);
});

test('a racing recall keeps new typing and drops the independently staged text on delivery conflict', async () => {
  const recallEnd = source.indexOf("window.addEventListener('pagehide'", end);
  const recall = source.slice(end, recallEnd < 0 ? source.indexOf("document.addEventListener('keydown'", end) : recallEnd);
  const request = Promise.withResolvers();
  class RequestError extends Error {
    status = 409;
    detail = { code: 'routed-message-used' };
  }
  const prompt = { value: '', focus() {} };
  const context = { id: 'synthetic', state: { attachments: [], routed: [] }, selected: new Map() };
  const projectInput = { value: '' };
  const noOp = () => {};
  const storage = new Map();
  const notices: string[] = [];
  const takeBack = runInNewContext(recall + '\ntakeBackWaiting', {
    stopped: false, prompt, find: () => projectInput, sendMode: { value: 'merge' }, replies: new Map(),
    renderReply: noOp, updateAttachmentCount: noOp, setControls: noOp, request: () => request.promise,
    RequestError, current: context, render: noOp, refresh: noOp, showError: (notice: string) => notices.push(notice),
    message: (key: string) => key,
    drafts: new Map(), crypto,
    sessionStorage: { getItem: (key: string) => storage.get(key), setItem: (key: string, data: string) => storage.set(key, data),
      removeItem: (key: string) => storage.delete(key) },
  });
  const pending = takeBack(context, { id: 'first', draft: { text: 'Queued synthetic text', attachments: [] },
    reason: 'owner-queue', decision: 'queue', revision: 1 });
  prompt.value += 'more owner text';
  request.reject(new RequestError());
  await pending;
  assert.equal(prompt.value, 'more owner text');
  assert.deepEqual(notices, ['routed.recall-already-sent']);
});


test('a queue edit submits its original revision and keeps the editor open on conflict', async () => {
  const from = source.indexOf('async function reviseWaiting');
  const until = source.indexOf('async function syncForkSessions', from);
  const context = { id: 'synthetic', state: { routed: [] }, editingRouted: 'queued' };
  const conflict = new Error('Synthetic revision conflict');
  const errors: Error[] = [];
  const revise = runInNewContext(source.slice(from, until) + '\nreviseWaiting', {
    stopped: false, current: context, render: () => {}, refresh: () => {},
    showError: (error: Error) => errors.push(error),
    request: async (_url: string, { data }: { data: { revision?: number } }) => {
      if (data.revision === 12) throw conflict;
      return { id: 'queued' };
    },
  });
  await revise(context, 'queued', 'Edited in the first tab', 12);
  assert.equal(context.editingRouted, 'queued');
  assert.deepEqual(errors, [conflict]);
});

test('a follow-up row stays visible until its own user message is in the transcript', () => {
  const module = readFileSync(new URL('../../apps/web/src/routed-messages.js', import.meta.url), 'utf8');
  const declaration = module.slice(module.indexOf('export function visibleRouted'), module.indexOf('/** Messages still waiting'));
  const visible = runInNewContext(declaration.replace('export ', '') + 'visibleRouted');
  const routed = [{ id: 'queued', runId: 'follow-up', state: 'follow-up' }];
  assert.equal(visible(routed, [{ role: 'assistant', runId: 'follow-up' }]).length, 1);
  assert.equal(visible(routed, [{ role: 'user', runId: 'unrelated' }]).length, 1);
  assert.equal(visible(routed, [{ role: 'user', runId: 'follow-up' }]).length, 0);
});
