// Fuzzes OEP's host side of the Application page bridge (docs/design/APPLICATION_SELF_CONTAINED_UI.md §6.2 "Bridge
// abuse", "Prototype pollution"): seeded random, malformed, oversized and deeply nested messages from a page. The host
// never throws, answers every request that carries a usable id exactly once, passes only clean values to its handlers,
// leaves Object.prototype alone and goes silent after it is closed.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { bridgeLimits, serveBridge } from '../../apps/web/src/app-bridge-host.js';

function random(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

const methods = ['viewer.get', 'viewer.set', 'jobs.start', 'data.read', 'bi.start', 'network.request', 'sources.read',
  'drafts.create', '', 'a', 'a.b.c.d', '__proto__.x', 'x'.repeat(80), 'host.info'];
const keys = ['a', 'id', 'method', 'params', '__proto__', 'constructor', 'prototype', 'value', 'key', 'π'];

function value(next: () => number, depth = 0): unknown {
  const pick = Math.floor(next() * (depth > 30 ? 6 : 10));
  switch (pick) {
    case 0: return null;
    case 1: return next() < 0.5;
    case 2: return [0, -1, 1.5, 2 ** 60, Number.MAX_SAFE_INTEGER, Infinity, NaN][Math.floor(next() * 7)];
    case 3: return 'x'.repeat(Math.floor(next() * 64));
    case 4: return next() < 0.05 ? 'y'.repeat(bridgeLimits.json + 10) : 'text';
    case 5: return new ArrayBuffer(Math.floor(next() * 32));
    case 6: case 7: return Array.from({ length: Math.floor(next() * 4) }, () => value(next, depth + 1));
    default: {
      const entries = Array.from({ length: Math.floor(next() * 4) }, () => [keys[Math.floor(next() * keys.length)], value(next, depth + 1)]);
      // JSON.parse makes "__proto__" an own key, as a structured clone from the page would.
      return next() < 0.3 ? JSON.parse(JSON.stringify(Object.fromEntries(entries.filter(([, item]) => !(item instanceof ArrayBuffer))))) :
        Object.fromEntries(entries);
    }
  }
}

function message(next: () => number, id: number): unknown {
  const shape = Math.floor(next() * 8);
  if (shape === 0) return value(next);
  const request: Record<string, unknown> = {
    id: shape === 1 ? value(next) : id,
    method: shape === 2 ? value(next) : methods[Math.floor(next() * methods.length)],
    params: shape === 3 ? value(next) : value(next),
  };
  if (shape === 4) request.extra = 1;
  if (shape === 5) {
    // Nested past the limit.
    let nested: unknown = 'deep';
    for (let level = 0; level < bridgeLimits.depth + 4; level++) nested = { a: nested };
    request.params = { nested };
  }
  return request;
}

test('the host bridge survives seeded random page messages and answers each usable request once', async () => {
  const before = Object.getOwnPropertyNames(Object.prototype).sort();
  const channel = new MessageChannel();
  const seen: unknown[] = [];
  const hostErrors: unknown[] = [];
  const inspect = (params: unknown) => {
    // Handlers get null-prototype copies or plain values only, never a reserved key.
    const visit = (item: unknown) => {
      if (!item || typeof item !== 'object' || item instanceof ArrayBuffer) return;
      if (!Array.isArray(item)) assert.equal(Object.getPrototypeOf(item), null);
      for (const key of Object.keys(item)) {
        assert.ok(!['__proto__', 'constructor', 'prototype'].includes(key), key);
        visit((item as Record<string, unknown>)[key]);
      }
    };
    visit(params);
    seen.push(params);
  };
  const host = serveBridge(channel.port1, {
    handlers: { 'viewer.get': params => { inspect(params); return { value: null }; }, 'viewer.set': params => { inspect(params); return null; } },
    forward: async (_method, params) => { seen.push(params); return { ok: true }; },
    onError: error => hostErrors.push(error),
  });
  const replies = new Map<number, number>();
  channel.port2.addEventListener('message', ({ data: reply }: MessageEvent<{ id?: number }>) => {
    if (typeof reply?.id === 'number') replies.set(reply.id, (replies.get(reply.id) ?? 0) + 1);
  });
  channel.port2.start();
  try {

  const next = random(0x0e9a);
  const usable = new Set<number>();
  for (let index = 1; index <= 600; index++) {
    const data = message(next, index);
    if (data && typeof data === 'object' && (data as { id?: unknown }).id === index) usable.add(index);
    channel.port2.postMessage(data);
    if (index % 50 === 0) await delay(5);
  }
  await delay(300);
  for (const id of usable) assert.equal(replies.get(id), 1, 'request ' + id + ' answered once');
  for (const [id, count] of replies) assert.equal(count, 1, 'reply ' + id);
  assert.ok(hostErrors.length > 0, 'messages without a usable id are reported to the host, not answered');
  assert.ok(seen.length > 0, 'some requests reached the handlers');
  assert.equal(host.pending, 0);
  assert.deepEqual(Object.getOwnPropertyNames(Object.prototype).sort(), before);
  assert.equal(({} as Record<string, unknown>).polluted, undefined);

  // After close, the page's messages go nowhere.
  host.close();
  const answered = replies.size;
  const reached = seen.length;
  channel.port2.postMessage({ id: 9_999, method: 'viewer.get', params: {} });
  await delay(100);
  assert.equal(replies.size, answered);
  assert.equal(seen.length, reached);
  } finally {
    host.close();
    channel.port2.close();
  }
});
