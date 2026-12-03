import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../../apps/web/src/app.js', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const slice = (from: string, to: string) => {
  const start = source.indexOf(from);
  const end = source.indexOf(to, start);
  assert.ok(start >= 0 && end > start, from);
  return source.slice(start, end);
};

type Element = { tag: string; text?: string; className?: string; dataset: Record<string, string>; children: Element[];
  append: (...items: Element[]) => void; replaceChildren: (...items: Element[]) => void };

function element(tag: string, text?: string, className?: string): Element {
  const item: Element = { tag, text, className, dataset: {}, children: [],
    append: (...items) => { item.children.push(...items); },
    replaceChildren: (...items) => { item.children = items; } };
  return item;
}

const timingCode = slice('const seconds = (ms) =>', 'function toolCard(') +
  slice('function helperTimingDetails(', 'function render(context)');
const context = () => runInNewContext(timingCode + '\n({ appendRunTimings, turnTiming })', {
  node: element, joinText: (parts: string[], separator = '') => parts.join(separator), formatNumber: String,
  message: (key: string, params?: Record<string, unknown>) => key + (params ? ' ' + JSON.stringify(params) : ''),
}) as { appendRunTimings: (runs: object[], anchors: Map<string, Element>, turn: Map<string, Element>, helper: Map<string, Element>) => void };

const timing = { totalMs: 4200, modelCalls: 2, modelMs: 3000, firstTokenMs: 800, toolCalls: 1, toolMs: 500, overheadMs: 700, queueMs: 10,
  phases: { prepare: 300, submit: 120, loop: 3500, finish: 200 }, tools: [{ name: 'oep_web_search', ms: 500, outcome: 'ok' }] };

test('a completed turn renders its advanced timing line under its last message', () => {
  const { appendRunTimings } = context();
  const anchor = element('article');
  appendRunTimings([{ id: 'run-1', state: 'verified', finishedAt: 2, timing }, { id: 'run-without-timing', state: 'verified' },
    { id: 'run-without-message', state: 'failed', timing }], new Map([['run-1', anchor], ['run-without-timing', element('article')]]),
  new Map(), new Map());
  assert.equal(anchor.children.length, 1);
  const [card] = anchor.children;
  assert.equal(card.tag, 'details');
  assert.equal(card.className, 'turn-timing');
  assert.equal(card.dataset.timing, 'run-1');
  const [summary, line, phases, tools] = card.children;
  assert.equal(summary.text, 'ui.advanced');
  assert.match(line.text!, /chat\.timing-total-seconds \{"seconds":"4\.2"\}/);
  assert.match(line.text!, /chat\.timing-model-count-seconds \{"count":2,"seconds":"3\.0"\}/);
  assert.match(phases.text!, /"submit":"0\.1"/);
  assert.match(tools.text!, /oep_web_search/);
});

test('a refresh keeps the timing card it already drew and a helper turn shows its breakdown', () => {
  const { appendRunTimings } = context();
  const first = element('article');
  appendRunTimings([{ id: 'run-1', timing }], new Map([['run-1', first]]), new Map(), new Map());
  const again = element('article');
  appendRunTimings([{ id: 'run-1', timing }], new Map([['run-1', again]]), new Map([['run-1', first.children[0]]]), new Map());
  assert.equal(again.children[0], first.children[0]);

  const helper = element('article');
  appendRunTimings([{ id: 'helper-run', finishedAt: 5, helperTiming: { totalMs: 9000, cliMs: 7000 } },
    { id: 'helper-running', helperTiming: { totalMs: 1 } }],
  new Map([['helper-run', helper], ['helper-running', element('article')]]), new Map(), new Map());
  assert.equal(helper.children.length, 1);
  assert.equal(helper.children[0].className, 'helper-turn-timing');
  assert.equal(helper.children[0].dataset.helperTiming, 'helper-run');
});

test('the transcript render draws the timing cards of every run', () => {
  const render = slice('function render(context) {', '// A conversation OEP opened for a message sent during another conversation');
  assert.match(render, /appendRunTimings\(state\.runs, anchors, priorTurnTimings, priorTimings\);/);
  // The cards are attached before the fragment replaces the transcript.
  assert.ok(render.indexOf('appendRunTimings(') < render.indexOf('messages.replaceChildren(fragment)'));
});
