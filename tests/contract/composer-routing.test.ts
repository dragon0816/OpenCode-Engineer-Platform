import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

// The page's send goes through its resend policy (turn-submit.js), which the page imports and these slices are given.
const { submitWithResend } = await import(new URL('../../apps/web/src/turn-submit.js', import.meta.url).href) as
  { submitWithResend: (send: () => Promise<unknown>, options?: object) => Promise<unknown> };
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
  const noOp = () => {};
  const storage = new Map();
  const notices: string[] = [];
  const takeBack = runInNewContext(recall + '\ntakeBackWaiting', {
    stopped: false, prompt, sendMode: { value: 'merge' }, replies: new Map(),
    renderReply: noOp, updateAttachmentCount: noOp, setControls: noOp, request: () => request.promise,
    RequestError, current: context, render: noOp, refresh: noOp, showError: (notice: string) => notices.push(notice),
    message: (key: string) => key,
    drafts: new Map(), crypto,
    sessionStorage: { getItem: (key: string) => storage.get(key), setItem: (key: string, data: string) => storage.set(key, data),
      removeItem: (key: string) => storage.delete(key) },
  });
  const pending = takeBack(context, { id: 'first', draft: { text: 'Queued synthetic text', attachments: [], projectFiles: ['sample.txt'] },
    reason: 'owner-queue', decision: 'queue', revision: 1 });
  const stored = JSON.parse(storage.get('oep.recalledDraft.synthetic'));
  assert.equal('projectFiles' in stored.composer || 'projectFiles' in stored.pending.draft, false);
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
    submitWithResend, request: async (_url: string, { data }: { data: { revision?: number } }) => {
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
    const hooks = {} as { submit?: () => Promise<void> };
    const noOp = () => {};
    const page = runInNewContext(recall + submit + '\n({ saveRecallComposer })', {
      prompt, current: context, arriving: undefined, send: { disabled: running }, sendWhileRunning: { hidden: !running }, sendMode: { value: 'queue' },
      defaultBusyInputMode: 'merge', submitted: new Map(), replies: new Map(), drafts: new Map(), knownSessions: new Map(), crypto,
      find: (id: string) => id === 'composer' ? { addEventListener: (_event: string, fn: (event: object) => Promise<void>) => {
        hooks.submit = () => fn({ preventDefault: noOp });
      } } : undefined,
      RequestError: Error, setControls: noOp, showError: noOp, sending: false, updateAttachmentCount: noOp, renderReply: noOp,
      updateProgress: noOp, refresh: noOp, stopped: false, clearKeptNote: noOp,
      submitWithResend, request: async (_route: string, { data }: { data: { id: string; text: string } }) => {
        requests.push(data);
        return requests.length === 1 ? firstResponse.promise : { routed: { id: data.id } };
      },
      sessionStorage: { getItem: (k: string) => store.get(k), setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) },
    });
    return { submit: hooks.submit!, pagehide: () => page.saveRecallComposer(context) };
  }
  store.set('oep.recalledDraft.synthetic', JSON.stringify({ composer: { text: 'Synthetic recalled message', projectFiles: 'sample.txt' } }));
  const original = tab(true);
  const inFlight = original.submit();
  assert.equal(requests.length, 1);
  assert.equal('projectFiles' in requests[0], false);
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
    current: context, arriving: undefined, prompt, crypto, send: { disabled: true }, sendWhileRunning: { hidden: false, disabled: false },
    sendMode: { value: 'queue' }, defaultBusyInputMode: 'queue', stopped: false, submitted: new Map(), replies: new Map(),
    drafts: new Map(), sending: false, setControls: noOp, showError: noOp, renderReply: noOp, refresh: noOp,
    updateAttachmentCount: noOp, updateProgress: noOp, forgetRecall: noOp, clearKeptNote: noOp,
    find: (id: string) => id === 'composer' ? composer : { hidden: true },
    submitWithResend, request: async (_url: string, { data }: { data: { route?: string } }) => { sent.push(data); return {}; },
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
    current: context, arriving: undefined, prompt, crypto, send: { disabled: true }, sendWhileRunning: { hidden: false, disabled: false },
    sendMode: { value: '' }, defaultBusyInputMode: 'interrupt', stopped: false, submitted: new Map(), replies: new Map(),
    drafts: new Map(), sending: false, setControls: noOp, showError: noOp, renderReply: noOp, refresh: noOp,
    updateAttachmentCount: noOp, updateProgress: noOp, forgetRecall: noOp, clearKeptNote: noOp,
    find: (id: string) => id === 'composer' ? composer : { hidden: true },
    submitWithResend, request: async (_url: string, { data }: { data: { route?: string } }) => { sent.push(data); return {}; },
  });
  for (const handler of keyHandlers) handler({ key: 'Enter', preventDefault: noOp });
  await sendDraft;
  assert.equal(sent[0]?.route, undefined);
});

// Field report on 1.0.41 (P4): Enter 418 ms after 「新對話」 posted the turn to the previous conversation, because the new
// one was selected only when its request returned 3.3 s later.
type DraftGatewayModel = { provider: 'gateway'; model: string };
type SessionRequest = { modelSelection?: DraftGatewayModel; freezeModel?: boolean };

function composerPage(createSession: (data: SessionRequest) => Promise<{ id: string }>,
  modelSettings?: { defaultAlias: string; aliases: { alias: string }[] }) {
  const opening = slice('/**\n * Opens a conversation that needs a request first', 'const attachOptions');
  const refreshDraftModel = slice('function updateDraftGatewayModel', 'function applyModel');
  const keyHandlers: ((event: object) => void)[] = [];
  const drafts = new Map<string, { text: string }>();
  const turns: { route: string; text: string }[] = [];
  const errors: unknown[] = [];
  const noOp = () => {};
  const prompt = { value: '', readOnly: false, focus: noOp, setAttribute: noOp, removeAttribute: noOp,
    addEventListener: (_event: string, handler: typeof keyHandlers[number]) => keyHandlers.push(handler) };
  const send = { disabled: false };
  const toasts: string[] = [];
  // The note above the composer, as the page shows it.
  const toast = { textContent: '' };
  let pending: Promise<void> | undefined;
  let onSubmit: (event: object) => Promise<void>;
  const composer = {
    addEventListener: (_event: string, handler: typeof onSubmit) => { onSubmit = handler; },
    requestSubmit: () => { pending = onSubmit({ preventDefault: noOp }); },
  };
  const conversation = (id: string, running = false) => ({ id, path: '/sessions/' + id, selected: new Map(), draftUploads: new Set(),
    state: { runs: running ? [{ id: 'running-turn', state: 'running' }] : [], routed: [] } });
  const sandbox = {
    current: conversation('previous', true) as ReturnType<typeof conversation> | undefined, arriving: undefined as { held: boolean | string } | undefined,
    prompt, send, sendWhileRunning: { hidden: false, disabled: false }, sendMode: { value: '' }, cancelTurn: { hidden: true, disabled: true },
    crypto, stopped: false, projectBusy: false, sending: false, submitted: new Map(), replies: new Map(), drafts,
    newSessionSelection: undefined as DraftGatewayModel | undefined, newSessionModelFallback: undefined,
    receiveModelUpdate: noOp, updateSessionAlias: noOp,
    knownSessions: new Map<string, object>([['previous', {}], ['other', {}]]),
    assistantEntries: [{ id: 'main', workspaces: [{ id: 'workspace', isDefault: true }] }], agentEditor: { leave: () => true },
    narrowNavigation: { matches: false }, sessionsPath: () => '/sessions', renderAgents: noOp, renderSessions: noOp,
    addSession: (session: { id: string }) => { sandbox.knownSessions.set(session.id, session); },
    readRecall: () => null, message: (key: string) => key, resolveText: (key: string) => key,
    setText: (target: { textContent?: string }, key: string) => { target.textContent = key; toasts.push(key); },
    renderReply: noOp, refresh: noOp, updateAttachmentCount: noOp, updateProgress: noOp, forgetRecall: noOp,
    showError: (error: unknown) => { if (error) errors.push(error); }, RequestError: Error,
    // As in the page: while a conversation is opened the send button belongs to it; the previous one is busy.
    setControls: () => { send.disabled = sandbox.arriving ? Boolean(sandbox.arriving.held) : Boolean(sandbox.current?.state.runs.length); },
    // As in the page: a conversation still being opened is given up, the composer is saved as the draft of the
    // conversation being left and the opened one's is loaded.
    select: (id: string) => {
      page.clearKeptNote();
      page.leaveArrival();
      if (sandbox.current) drafts.set(sandbox.current.id, { text: prompt.value });
      sandbox.current = conversation(id);
      prompt.value = drafts.get(id)?.text ?? '';
    },
    find: (id: string) => id === 'composer' ? composer : id === 'command-toast' ? toast :
      { hidden: id !== 'chat-view', click: noOp },
    submitWithResend, request: async (route: string, { data }: { data?: SessionRequest & { text?: string } } = {}) => {
      if (route === '/api/settings/model') return modelSettings;
      if (route === '/sessions') return createSession(data!);
      turns.push({ route, text: data!.text! });
      return {};
    },
  };
  sandbox.setControls();
  const page = runInNewContext(refreshDraftModel + opening + source.slice(start, end) + submit +
    '\n({ createAgentSession, leaveArrival, heldForArrival, clearKeptNote })', sandbox) as
    { createAgentSession: (agent: string) => Promise<unknown>; leaveArrival: () => void; heldForArrival: (kind?: string) => Promise<boolean>;
      clearKeptNote: () => void };
  return { page, sandbox, prompt, send, drafts, turns, errors, toasts, toast,
    enter: () => { for (const handler of keyHandlers) handler({ key: 'Enter', preventDefault: noOp }); return pending; } };
}

test('a message sent while a new conversation is being created waits and goes to the new conversation', async () => {
  const created = Promise.withResolvers<{ id: string }>();
  const { page, sandbox, prompt, send, drafts, turns, enter } = composerPage(() => created.promise);
  prompt.value = 'Draft of the previous conversation';
  const creating = page.createAgentSession('main');
  // From the click on, the composer is the new conversation's: empty, and sending is possible although the previous turn runs.
  assert.equal(prompt.value, '');
  assert.equal(send.disabled, false);
  assert.ok(sandbox.arriving);
  prompt.value = 'Message for the new conversation';
  const sent = enter();
  assert.ok(sent, 'Enter is kept, not dropped');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(turns, [], 'nothing is posted to the previous conversation');
  assert.equal(prompt.readOnly, true);
  assert.equal(send.disabled, true, 'a second Enter cannot send the same text twice');
  await enter();
  assert.deepEqual(turns, []);
  created.resolve({ id: 'created' });
  await Promise.all([creating, sent]);
  assert.deepEqual(turns, [{ route: '/sessions/created/turns', text: 'Message for the new conversation' }]);
  assert.equal(sandbox.current?.id, 'created');
  assert.equal(prompt.readOnly, false);
  assert.equal(prompt.value, '');
  assert.equal(drafts.get('previous')?.text, 'Draft of the previous conversation');
  assert.equal(sandbox.arriving, undefined);
});

test('text typed while a new conversation is being created arrives in it unsent', async () => {
  const created = Promise.withResolvers<{ id: string }>();
  const { page, sandbox, prompt, drafts, turns } = composerPage(() => created.promise);
  prompt.value = 'Draft of the previous conversation';
  const creating = page.createAgentSession('main');
  prompt.value = 'Typed during creation';
  created.resolve({ id: 'created' });
  await creating;
  assert.equal(sandbox.current?.id, 'created');
  assert.equal(prompt.value, 'Typed during creation');
  assert.equal(drafts.get('previous')?.text, 'Draft of the previous conversation');
  assert.deepEqual(turns, []);
});

test('a message held for a conversation that could not be created is not sent anywhere', async () => {
  const created = Promise.withResolvers<{ id: string }>();
  const { page, sandbox, prompt, turns, errors, enter } = composerPage(() => created.promise);
  prompt.value = 'Draft of the previous conversation';
  const creating = page.createAgentSession('main');
  prompt.value = 'Message for the new conversation';
  const sent = enter();
  const failure = new Error('Synthetic creation failure');
  created.reject(failure);
  await Promise.all([creating, sent]);
  assert.deepEqual(turns, []);
  assert.equal(sandbox.current?.id, 'previous');
  assert.equal(prompt.readOnly, false);
  assert.equal(prompt.value, 'Draft of the previous conversation\nMessage for the new conversation');
  assert.deepEqual(errors, [failure]);
  assert.equal(sandbox.arriving, undefined);
});

test('the first message with no conversation open creates one and is sent there', async () => {
  const created = Promise.withResolvers<{ id: string }>();
  const { sandbox, prompt, turns, enter } = composerPage(() => created.promise);
  sandbox.current = undefined;
  sandbox.setControls();
  prompt.value = 'First message';
  const sent = enter();
  assert.equal(prompt.value, 'First message', 'the text stays visible while the conversation is created');
  created.resolve({ id: 'created' });
  await sent;
  assert.deepEqual(turns, [{ route: '/sessions/created/turns', text: 'First message' }]);
});

test('sending the first message retries session creation when its draft Gateway alias was just removed', async () => {
  const attempts: (string | undefined)[] = [];
  const { sandbox, prompt, turns, errors, enter } = composerPage(async ({ modelSelection }) => {
    attempts.push(modelSelection?.model);
    if (modelSelection?.model === 'retired') throw Object.assign(new Error('Unapproved alias'), { detail: { code: 'unapproved-model' } });
    return { id: 'created' };
  }, { defaultAlias: 'available', aliases: [{ alias: 'available' }] });
  sandbox.current = undefined;
  sandbox.newSessionSelection = { provider: 'gateway', model: 'retired' };
  sandbox.setControls();
  prompt.value = 'First message with a stale selection';
  await enter();
  assert.deepEqual(attempts, ['retired', 'available']);
  assert.deepEqual(turns, [{ route: '/sessions/created/turns', text: 'First message with a stale selection' }]);
  assert.deepEqual(errors, []);
});

// Review of the 1.0.41 field fixes (F2). The buttons of the other conversations stay usable while a new one is created.
// Clicking one saved the text typed for the new conversation as the draft of the conversation being left, over the
// draft it had, a message sent with Enter was never sent, and the page then jumped to the new conversation.
test('opening another conversation while a new one is created keeps every draft and stays where the owner went', async () => {
  const created = Promise.withResolvers<{ id: string }>();
  const { page, sandbox, prompt, drafts, turns, toasts } = composerPage(() => created.promise);
  drafts.set('other', { text: 'Draft of the other conversation' });
  prompt.value = 'Draft of the previous conversation';
  const creating = page.createAgentSession('main');
  prompt.value = 'Typed for the new conversation';
  sandbox.select('other');
  assert.equal(sandbox.current?.id, 'other');
  assert.equal(prompt.value, 'Draft of the other conversation');
  assert.equal(drafts.get('previous')?.text, 'Draft of the previous conversation', 'the left conversation keeps its own draft');
  assert.equal(sandbox.arriving, undefined);
  prompt.value = 'Draft of the other conversation, edited';
  created.resolve({ id: 'created' });
  await creating;
  assert.equal(sandbox.current?.id, 'other', 'the page does not jump to the new conversation');
  assert.equal(prompt.value, 'Draft of the other conversation, edited');
  assert.equal(drafts.get('created')?.text, 'Typed for the new conversation', 'the typed text waits in the new conversation');
  assert.deepEqual(toasts, ['chat.typed-kept-as-draft']);
  assert.deepEqual(turns, []);
  sandbox.select('created');
  assert.equal(prompt.value, 'Typed for the new conversation');
});

// Field report on 1.0.42: the note 「你輸入的內容已保留為剛才開啟中對話的草稿。」 stayed above the composer after the owner
// had opened other conversations.
test('the note that text was kept as a draft is taken away at the next switch or send', async () => {
  const kept = async () => {
    const created = Promise.withResolvers<{ id: string }>();
    const opened = composerPage(() => created.promise);
    const creating = opened.page.createAgentSession('main');
    opened.prompt.value = 'Typed for the new conversation';
    opened.sandbox.select('other');
    created.resolve({ id: 'created' });
    await creating;
    assert.equal(opened.toast.textContent, 'chat.typed-kept-as-draft');
    return opened;
  };
  const switched = await kept();
  switched.sandbox.select('previous');
  assert.equal(switched.toast.textContent, '', 'opening another conversation takes the note away');
  const sent = await kept();
  sent.sandbox.setControls();
  sent.prompt.value = 'Next message';
  await sent.enter();
  assert.deepEqual(sent.turns, [{ route: '/sessions/other/turns', text: 'Next message' }]);
  assert.equal(sent.toast.textContent, '', 'sending a message takes the note away');
  // A note that something else has put there since is not the kept-draft note any more and stays.
  const replaced = await kept();
  replaced.toast.textContent = 'chat.session-deleted';
  replaced.sandbox.select('previous');
  assert.equal(replaced.toast.textContent, 'chat.session-deleted');
});

test('a creation the owner switched away from gives callers no conversation to fill', async () => {
  const created = Promise.withResolvers<{ id: string }>();
  const { page, sandbox, prompt, drafts } = composerPage(() => created.promise);
  drafts.set('other', { text: 'Draft of the other conversation' });
  const creating = page.createAgentSession('main');
  sandbox.select('other');
  created.resolve({ id: 'created' });
  assert.equal(await creating, undefined, 'a skill prompt or regenerated text must not replace the other draft');
  assert.equal(sandbox.current?.id, 'other');
  assert.equal(prompt.value, 'Draft of the other conversation');
});

test('a creation that lands returns the new conversation', async () => {
  const { page, sandbox } = composerPage(async () => ({ id: 'created' }));
  const session = await page.createAgentSession('main');
  assert.equal((session as { id?: string } | undefined)?.id, 'created');
  assert.equal(sandbox.current?.id, 'created');
});

test('a message held for a new conversation is kept as its draft when the owner opens another conversation first', async () => {
  const created = Promise.withResolvers<{ id: string }>();
  const { page, sandbox, prompt, drafts, turns, toasts, enter } = composerPage(() => created.promise);
  prompt.value = 'Draft of the previous conversation';
  const creating = page.createAgentSession('main');
  prompt.value = 'Message for the new conversation';
  const sent = enter();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(prompt.readOnly, true);
  sandbox.select('other');
  await sent;
  assert.equal(prompt.readOnly, false, 'the composer of the conversation the owner opened is usable');
  assert.equal(prompt.value, '');
  assert.equal(drafts.get('previous')?.text, 'Draft of the previous conversation');
  created.resolve({ id: 'created' });
  await creating;
  assert.deepEqual(turns, [], 'the message is sent nowhere by itself');
  assert.equal(sandbox.current?.id, 'other');
  assert.equal(drafts.get('created')?.text, 'Message for the new conversation');
  assert.deepEqual(toasts, ['chat.message-kept-as-draft'], 'the owner is told that the message was not sent');
});

test('text typed for a conversation that could not be created returns to the conversation it was typed in', async () => {
  const created = Promise.withResolvers<{ id: string }>();
  const { page, sandbox, prompt, drafts, turns, errors } = composerPage(() => created.promise);
  prompt.value = 'Draft of the previous conversation';
  const creating = page.createAgentSession('main');
  prompt.value = 'Typed for the new conversation';
  sandbox.select('other');
  const failure = new Error('Synthetic creation failure');
  created.reject(failure);
  await creating;
  assert.equal(sandbox.current?.id, 'other');
  assert.equal(prompt.value, '');
  assert.equal(drafts.get('previous')?.text, 'Draft of the previous conversation\nTyped for the new conversation');
  assert.deepEqual(turns, []);
  assert.deepEqual(errors, [failure]);
});

// F10: `/stop` typed while a new conversation was being created stopped the turn of the conversation being left.
function commandsOn({ page, sandbox, prompt }: ReturnType<typeof composerPage>) {
  const module = readFileSync(new URL('../../apps/web/src/commands.js', import.meta.url), 'utf8').replaceAll('\r\n', '\n')
    .replace(/^import .*\n/, '').replace('export function bindCommands', 'function bindCommands');
  const ran: string[] = [];
  const reports: unknown[] = [];
  const list = { hidden: true, children: [], replaceChildren: () => {} };
  const bind = runInNewContext(module + '\nbindCommands', { message: (key: string) => key, joinText: (parts: string[]) => parts.join(' '),
    setText: () => {}, document: {} }) as (...args: unknown[]) => () => Promise<void>;
  const execute = bind(prompt, list, {}, {
    '/stop': () => { ran.push('/stop in ' + sandbox.current?.id); },
    '/theme': (value: string) => { ran.push('/theme ' + value); },
  }, (error: unknown) => { if (error) reports.push(error); },
  // As in the page.
  (name: string) => ['/new', '/theme', '/help', '/clear-search'].includes(name) || page.heldForArrival('command'));
  return { execute, ran, reports };
}

test('a slash command typed while a new conversation is created waits and acts on the new conversation', async () => {
  const created = Promise.withResolvers<{ id: string }>();
  const composer = composerPage(() => created.promise);
  const { page, sandbox, prompt } = composer;
  const { execute, ran } = commandsOn(composer);
  const creating = page.createAgentSession('main');
  prompt.value = '/stop';
  const stopping = execute();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(ran, [], 'the turn of the conversation being left is not stopped');
  assert.equal(prompt.value, '/stop');
  assert.equal(prompt.readOnly, true);
  assert.equal(sandbox.arriving?.held, 'command');
  created.resolve({ id: 'created' });
  await Promise.all([creating, stopping]);
  assert.deepEqual(ran, ['/stop in created']);
  assert.equal(prompt.value, '');
  assert.equal(prompt.readOnly, false);
});

test('a command that concerns no conversation runs at once, and a held command is not run where the owner went instead', async () => {
  const created = Promise.withResolvers<{ id: string }>();
  const composer = composerPage(() => created.promise);
  const { page, sandbox, prompt, drafts } = composer;
  const { execute, ran } = commandsOn(composer);
  const creating = page.createAgentSession('main');
  prompt.value = '/theme dark';
  await execute();
  assert.deepEqual(ran, ['/theme dark']);
  prompt.value = '/stop';
  const stopping = execute();
  await new Promise(resolve => setImmediate(resolve));
  sandbox.select('other');
  await stopping;
  created.resolve({ id: 'created' });
  await creating;
  assert.deepEqual(ran, ['/theme dark'], 'the command stopped nothing in another conversation');
  assert.equal(sandbox.current?.id, 'other');
  assert.equal(drafts.get('created')?.text, '/stop');
});
