import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lastTurnGivenResults } from '../../apps/adapter/src/http/chat.ts';
import { nonceMarker } from '../../apps/adapter/src/opencode/tool-transport.ts';
import { standingMarker, turnContext, turnMarker, withoutStandingContext } from '../../apps/adapter/src/opencode/turn-limits.ts';

const id = (digit: string) => `${digit.repeat(8)}-${digit.repeat(4)}-4${digit.repeat(3)}-8${digit.repeat(3)}-${digit.repeat(12)}`;
const nonce = 'a'.repeat(64);
const message = (digit: string, words: string, own: unknown[], standing: unknown[]) =>
  ({ role: 'user', content: words + turnMarker(id(digit)) + turnContext(own, standing) + nonceMarker(nonce) });

test('a turn’s context keeps what belongs to the turn apart from what every turn sends again', () => {
  assert.equal(turnContext(['quote', undefined, '', 'attachment list'], [false, 'guidance', 'workflows']),
    'quote\n\nattachment list' + standingMarker + 'guidance\n\nworkflows');
  assert.equal(turnContext(['quote'], [undefined, '']), 'quote');
  assert.equal(turnContext([], ['guidance']), standingMarker + 'guidance');
  assert.equal(turnContext([], []), '');
});

test('earlier turns lose their standing context in a later request; the current turn keeps it', () => {
  const first = message('1', 'First question', ['Completed delegations from this conversation: [...]'], ['Guidance A', 'Workflows: [...]']);
  const second = message('2', 'Second question', [], ['Guidance A']);
  const current = message('3', 'OK', ['Session attachment IDs: x'], ['Guidance A', 'Earlier delegations: [...]']);
  const messages = [{ role: 'system', content: 'System' + standingMarker + 'not a turn message' }, first,
    { role: 'assistant', content: 'Answer' + standingMarker + 'quoted by the model' }, second, { role: 'assistant', content: 'Answer' }, current];
  const sent = withoutStandingContext(messages, 5);
  // What belonged to the first turn stays, with its nonce marker; the standing part is gone.
  assert.equal(sent[1].content, 'First question' + turnMarker(id('1')) + 'Completed delegations from this conversation: [...]' + nonceMarker(nonce));
  assert.equal(sent[3].content, 'Second question' + turnMarker(id('2')) + nonceMarker(nonce));
  // The current turn, the system prompt and the assistant's own text are sent as they are.
  assert.equal(sent[5], current);
  assert.equal(sent[0], messages[0]);
  assert.equal(sent[2], messages[2]);
  // The same message is changed the same way in every later request, so a provider's cache of the history stays valid.
  assert.deepEqual(withoutStandingContext([...messages, { role: 'assistant', content: 'OK' }, message('4', 'Next', [], ['Guidance A'])], 7).slice(0, 4),
    sent.slice(0, 4));
});

test('only a turn the Gateway model answered counts as having been given the delegation results', () => {
  const turns = [{ id: 'a', state: 'verified' }, { id: 'b', state: 'failed' }, { id: 'c', state: 'cancelled' },
    // A turn an external helper ran is given the owner's message only (review of 9a90d4f).
    { id: 'd', state: 'verified', external: { provider: 'codex_cli', text: '', digest: '', includesSources: false } },
    { id: 'e', state: 'running' }] as Parameters<typeof lastTurnGivenResults>[0];
  assert.equal(lastTurnGivenResults(turns, 'e')?.id, 'a');
  assert.equal(lastTurnGivenResults(turns, 'b')?.id, 'a');
  assert.equal(lastTurnGivenResults(turns, 'a'), undefined);
  assert.equal(lastTurnGivenResults(turns, 'unknown'), undefined);
  assert.equal(lastTurnGivenResults([...turns.slice(0, 4), { id: 'f', state: 'verified' }, { id: 'g', state: 'accepted' }] as typeof turns, 'g')?.id, 'f');
});

test('the owner’s own words are never cut, whatever they contain', () => {
  // The marker text typed by the owner comes before the turn marker: only OEP's appended part is looked at.
  const typed = { role: 'user', content: 'Why does the prompt say' + standingMarker + 'in it?' + turnMarker(id('1')) +
    turnContext(['own'], ['Guidance A']) + nonceMarker(nonce) };
  const [sent] = withoutStandingContext([typed, { role: 'user', content: 'now' }], 1);
  assert.equal(sent.content, 'Why does the prompt say' + standingMarker + 'in it?' + turnMarker(id('1')) + 'own' + nonceMarker(nonce));
  // A message without OEP's turn marker (another client's, or a continuation OpenCode added) is left alone.
  const foreign = { role: 'user', content: 'Text' + standingMarker + 'kept' };
  assert.equal(withoutStandingContext([foreign, { role: 'user', content: 'now' }], 1)[0], foreign);
  // Text parts of a message with attachments are handled like a plain message; other parts are untouched.
  const image = { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } };
  const withParts = { role: 'user', content: [{ type: 'text', text: 'Look' + turnMarker(id('2')) + turnContext([], ['Guidance A']) + nonceMarker(nonce) }, image] };
  const [parts] = withoutStandingContext([withParts, { role: 'user', content: 'now' }], 1);
  assert.deepEqual(parts.content, [{ type: 'text', text: 'Look' + turnMarker(id('2')) + nonceMarker(nonce) }, image]);
});
