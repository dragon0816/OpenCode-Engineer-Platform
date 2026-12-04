import assert from 'node:assert/strict';
import { connect, type AddressInfo } from 'node:net';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { workbenchKeepAliveMs, workbenchListener } from '../../apps/adapter/src/main.ts';

// The browser's resend policy is a plain JavaScript module.
type Options = { wait?: (ms: number) => Promise<void>; stopped?: () => boolean; pendingAttempts?: number; delays?: number[] };
const { submitWithResend, resendDelays } = await import(new URL('../../apps/web/src/turn-submit.js', import.meta.url).href) as {
  submitWithResend: <T>(send: () => Promise<T>, options?: Options) => Promise<T>; resendDelays: number[] };

const answer = (status: number, code: string) => Object.assign(new Error(code), { status, detail: { code } });
const reset = () => new TypeError('Failed to fetch');
/** A `send` that fails with each of `failures` in turn and then succeeds, and the waits the policy asked for. */
function sender(failures: unknown[]) {
  const waits: number[] = [];
  let sent = 0;
  const send = async () => {
    const failure = failures[sent++];
    if (failure !== undefined) throw failure;
    return { id: 'run', state: 'accepted' };
  };
  return { send, waits, wait: async (ms: number) => { waits.push(ms); }, count: () => sent };
}

test('a message whose send got no readable answer is sent again with the same ID, quietly', async () => {
  // 1.0.44 field report: a connection reset failed a message with no model call; sending it again worked.
  const once = sender([reset()]);
  assert.deepEqual(await submitWithResend(once.send, { wait: once.wait }), { id: 'run', state: 'accepted' });
  assert.equal(once.count(), 2);
  assert.deepEqual(once.waits, [resendDelays[0]]);

  // A service that is restarting answers nothing readable for a few seconds.
  const restarting = sender([reset(), reset(), reset(), reset()]);
  await submitWithResend(restarting.send, { wait: restarting.wait });
  assert.deepEqual(restarting.waits, resendDelays.slice(0, 4));

  // It gives up after the last wait and shows the failure: the owner still has the text and can send it again.
  const down = sender(Array.from({ length: 20 }, reset));
  await assert.rejects(submitWithResend(down.send, { wait: down.wait }), TypeError);
  assert.equal(down.count(), resendDelays.length + 1);
  assert.ok(resendDelays.reduce((sum, ms) => sum + ms, 0) <= 10_000, 'the owner is not kept waiting long');
});

test('an answer of OEP is not sent again, except the two that mean "ask again"', async () => {
  for (const refusal of [answer(409, 'message-id-in-use'), answer(403, 'pairing-expired'), answer(503, 'unavailable'), answer(409, 'agent-inactive')]) {
    const refused = sender([refusal]);
    await assert.rejects(submitWithResend(refused.send, { wait: refused.wait }), refusal);
    assert.equal(refused.count(), 1);
  }
  // The previous turn is still being reconciled: asked again every second, as before.
  const pending = sender([answer(409, 'turn-pending'), answer(409, 'turn-pending')]);
  await submitWithResend(pending.send, { wait: pending.wait });
  assert.deepEqual(pending.waits, [1000, 1000]);
  const stuck = sender(Array.from({ length: 40 }, () => answer(409, 'turn-pending')));
  await assert.rejects(submitWithResend(stuck.send, { wait: stuck.wait, pendingAttempts: 3 }));
  assert.equal(stuck.count(), 3);

  // After a resend, the first copy may be creating the turn at that moment: one more send returns that turn.
  const crossed = sender([reset(), answer(409, 'message-id-unavailable')]);
  assert.deepEqual(await submitWithResend(crossed.send, { wait: crossed.wait }), { id: 'run', state: 'accepted' });
  assert.equal(crossed.count(), 3);
  // Without a resend before it, or a second time, that answer is final (the ID belongs to another conversation).
  const foreign = sender([answer(409, 'message-id-unavailable')]);
  await assert.rejects(submitWithResend(foreign.send, { wait: foreign.wait }));
  assert.equal(foreign.count(), 1);
  const twice = sender([reset(), answer(409, 'message-id-unavailable'), answer(409, 'message-id-unavailable')]);
  await assert.rejects(submitWithResend(twice.send, { wait: twice.wait }));
  assert.equal(twice.count(), 3);

  // After a resend, "the model is being changed" can be the first copy applying the conversation's model before it
  // creates the turn: asked again until that copy is done (review of 9a90d4f). Without a resend before it, that answer
  // is about another request and is shown as before.
  const switching = sender([reset(), answer(409, 'model-changing'), answer(409, 'model-changing'), answer(409, 'model-changing')]);
  assert.deepEqual(await submitWithResend(switching.send, { wait: switching.wait }), { id: 'run', state: 'accepted' });
  assert.deepEqual(switching.waits, [resendDelays[0], 500, 500, 500]);
  const changing = sender([answer(409, 'model-changing')]);
  await assert.rejects(submitWithResend(changing.send, { wait: changing.wait }));
  assert.equal(changing.count(), 1);
  const never = sender([reset(), ...Array.from({ length: 20 }, () => answer(409, 'model-changing'))]);
  await assert.rejects(submitWithResend(never.send, { wait: never.wait }));
  assert.equal(never.count(), 10, 'the first send, and eight more after the resend');

  // A page that is closing stops asking.
  const closing = sender([reset(), reset()]);
  await assert.rejects(submitWithResend(closing.send, { wait: closing.wait, stopped: () => true }), TypeError);
  assert.equal(closing.count(), 1);
});

test('the workbench listener keeps an idle connection past the moment Node closes one by default', { timeout: 30_000 }, async () => {
  assert.equal(workbenchKeepAliveMs, 10 * 60_000);
  const listener = workbenchListener();
  assert.equal(listener.server.keepAliveTimeout, workbenchKeepAliveMs);
  listener.handle = (request, response) => {
    request.resume();
    request.on('end', () => response.writeHead(200, { 'content-type': 'application/json' }).end('{}'));
  };
  await new Promise<void>(resolve => listener.server.listen(0, '127.0.0.1', resolve));
  const { port } = listener.server.address() as AddressInfo;
  try {
    // A client that sends its second request on the same connection 6.2 s after the first: with Node's default (5 s
    // and a 1 s margin) the connection was closed at 6 s and this request was answered with a reset.
    const outcome = await new Promise<string>(resolve => {
      const socket = connect(port, '127.0.0.1');
      const post = 'POST /api/x HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\nContent-Length: 2\r\n\r\n{}';
      let answers = 0;
      let result = 'closed-without-answer';
      socket.on('data', chunk => {
        answers += String(chunk).split('HTTP/1.1 200').length - 1;
        if (answers === 2) { result = 'answered'; socket.destroy(); }
      });
      socket.on('error', error => { result = (error as NodeJS.ErrnoException).code ?? 'error'; });
      socket.on('close', () => resolve(result));
      socket.on('connect', async () => {
        socket.write(post);
        await delay(6_200);
        if (!socket.destroyed) socket.write(post);
      });
    });
    assert.equal(outcome, 'answered');
  } finally {
    listener.server.close();
    listener.server.closeAllConnections();
  }
});
