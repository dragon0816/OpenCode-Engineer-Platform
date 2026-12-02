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

const slice = (from: string, to: string) => source.slice(source.indexOf(from), source.indexOf(to, source.indexOf(from)));
const recall = slice('function recallKey', "window.addEventListener('pagehide'");
const submit = slice("find('composer').addEventListener('submit'", "find('turn-continue-button').addEventListener");

test('a recalled draft preserves its send ID when reloaded after server admission', async () => {
  const store = new Map<string, string>();
  const requests: { id: string; text: string }[] = [];
  const firstResponse = Promise.withResolvers<{ routed: object }>();
  function tab(running: boolean) {
    const context = { id: 'synthetic', path: '/synthetic', state: { attachments: [], runs: [], routed: [] },
      selected: new Map(), draftUploads: new Set(), recall: JSON.parse(store.get('oep.recalledDraft.synthetic') ?? 'null') };
    const prompt = { value: context.recall.composer.text };
    const projectInput = { value: '', closest: () => null };
    const hooks = {} as { submit?: () => Promise<void> };
    const noOp = () => {};
    const page = runInNewContext(recall + submit + '\n({ saveRecallComposer })', {
      prompt, current: context, send: { disabled: running }, sendWhileRunning: { hidden: !running }, sendMode: { value: 'queue' },
      defaultBusyInputMode: 'merge', submitted: new Map(), replies: new Map(), drafts: new Map(), knownSessions: new Map(), crypto,
      find: (id: string) => id === 'composer' ? { addEventListener: (_event: string, fn: (event: object) => Promise<void>) => {
        hooks.submit = () => fn({ preventDefault: noOp });
      } } : projectInput,
      RequestError: Error, setControls: noOp, showError: noOp, sending: false, updateAttachmentCount: noOp, renderReply: noOp,
      updateProgress: noOp, refresh: noOp, stopped: false,
      request: async (_route: string, { data }: { data: { id: string; text: string } }) => {
        requests.push(data);
        return requests.length === 1 ? firstResponse.promise : { routed: { id: data.id } };
      },
      sessionStorage: { getItem: (k: string) => store.get(k), setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) },
    });
    return { submit: hooks.submit!, pagehide: () => page.saveRecallComposer(context) };
  }
  store.set('oep.recalledDraft.synthetic', JSON.stringify({ composer: { text: 'Synthetic recalled message' } }));
  const original = tab(true);
  const inFlight = original.submit();
  assert.equal(requests.length, 1);
  const reloaded = tab(false);
  try {
    await reloaded.submit();
    assert.equal(requests.length, 2);
    assert.equal(requests[0].text, requests[1].text);
    assert.equal(requests[0].id, requests[1].id);
    assert.deepEqual(JSON.parse(JSON.stringify(requests[0])), JSON.parse(JSON.stringify(requests[1])));
  } finally { firstResponse.resolve({ routed: { id: requests[0].id } }); await inFlight; }
});

test('Tab transmits queue explicitly even if the displayed default also queues', async () => {
  const keyHandlers: ((event: object) => void)[] = [];
  const prompt = { value: 'Synthetic keyboard draft', addEventListener: (_event: string, handler: typeof keyHandlers[number]) => keyHandlers.push(handler) };
  const sent: { route?: string }[] = [];
  const noOp = () => {};
  const context = { id: 'synthetic', path: '/synthetic', state: { runs: [], routed: [] }, selected: new Map(), draftUploads: new Set() };
  let sendDraft: Promise<void> | undefined;
  let onSubmit: (event: object) => Promise<void>;
  const composer = {
    addEventListener: (_event: string, handler: typeof onSubmit) => { onSubmit = handler; },
    requestSubmit: () => { sendDraft = onSubmit({ preventDefault: noOp }); },
  };
  runInNewContext(source.slice(start, end) + submit, {
    current: context, prompt, crypto, send: { disabled: true }, sendWhileRunning: { hidden: false, disabled: false },
    sendMode: { value: 'queue' }, defaultBusyInputMode: 'queue', stopped: false, submitted: new Map(), replies: new Map(),
    drafts: new Map(), sending: false, setControls: noOp, showError: noOp, renderReply: noOp, refresh: noOp,
    updateAttachmentCount: noOp, updateProgress: noOp, forgetRecall: noOp,
    find: (id: string) => id === 'composer' ? composer : { hidden: true, value: '', closest: () => null },
    request: async (_url: string, { data }: { data: { route?: string } }) => { sent.push(data); return {}; },
  });
  for (const handler of keyHandlers) handler({ key: 'Tab', preventDefault: noOp });
  await sendDraft;
  assert.equal(sent[0]?.route, 'queue');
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
test('Enter leaves an unchanged cached default to the server', async () => {
  const keyHandlers: ((event: object) => void)[] = [];
  const prompt = { value: 'Synthetic keyboard draft', addEventListener: (_event: string, handler: typeof keyHandlers[number]) => keyHandlers.push(handler) };
  const sent: { route?: string }[] = [];
  const noOp = () => {};
  const context = { id: 'synthetic', path: '/synthetic', state: { runs: [], routed: [] }, selected: new Map(), draftUploads: new Set() };
  let sendDraft: Promise<void> | undefined;
  let onSubmit: (event: object) => Promise<void>;
  const composer = {
    addEventListener: (_event: string, handler: typeof onSubmit) => { onSubmit = handler; },
    requestSubmit: () => { sendDraft = onSubmit({ preventDefault: noOp }); },
  };
  runInNewContext(source.slice(start, end) + submit, {
    current: context, prompt, crypto, send: { disabled: true }, sendWhileRunning: { hidden: false, disabled: false },
    sendMode: { value: '' }, defaultBusyInputMode: 'interrupt', stopped: false, submitted: new Map(), replies: new Map(),
    drafts: new Map(), sending: false, setControls: noOp, showError: noOp, renderReply: noOp, refresh: noOp,
    updateAttachmentCount: noOp, updateProgress: noOp, forgetRecall: noOp,
    find: (id: string) => id === 'composer' ? composer : { hidden: true, value: '', closest: () => null },
    request: async (_url: string, { data }: { data: { route?: string } }) => { sent.push(data); return {}; },
  });
  for (const handler of keyHandlers) handler({ key: 'Enter', preventDefault: noOp });
  await sendDraft;
  assert.equal(sent[0]?.route, undefined);
});
