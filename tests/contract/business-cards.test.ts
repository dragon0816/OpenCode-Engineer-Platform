import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { BusinessCards } from '../../apps/adapter/src/runs/business-card-store.ts';

test('only a reviewed proposal changes contacts and stale approvals and reporting cycles are refused', () => {
  using db = new DatabaseSync(':memory:');
  db.exec(readFileSync('apps/adapter/migrations/018_business_cards.sql', 'utf8'));
  const cards = new BusinessCards(db, work => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  });
  const approve = (id: string) => cards.decide(id, 'approve');
  const candidate = { candidates: [{ name: 'Mira Example', email: 'mira@example.org' }, { name: 'Casey Example', email: 'casey@example.org' }] };
  const initial = cards.stage('initial', 'store-candidates', candidate, false);
  assert.equal(cards.stage('initial', 'store-candidates', candidate, false).id, initial.id);
  assert.deepEqual(cards.people({}), []);
  assert.deepEqual(cards.history(), []);
  approve(initial.id);
  const [person] = cards.people({ query: 'Mira' });
  const [manager] = cards.people({ query: 'Casey' });
  assert.equal(person.status, 'active');
  const newLine = cards.stage('line', 'set-reporting-line', { person: person.id, manager: manager.id, evidence_kind: 'title_inference' }, false);
  const competing = cards.stage('edit', 'edit-person', { person: person.id, fields: { title: 'Changed title' } }, false);
  approve(newLine.id);
  assert.throws(() => approve(competing.id), error => (error as { status: number }).status === 409);
  assert.equal(cards.proposal(competing.id).status, 'pending');
  cards.decide(competing.id, 'reject');
  assert.equal(cards.people({ query: 'Mira' })[0].title, undefined);
  assert.throws(() => cards.stage('cycle', 'set-reporting-line', { person: manager.id, manager: person.id }, false));
  const departure = cards.stage('departure', 'set-status', { person: person.id, status: 'left', effective_date: '2025-01-15' }, false);
  assert.equal(cards.people({ query: 'Mira' })[0].status, 'active');
  approve(departure.id);
  const [change] = cards.history(person.id);
  assert.equal(change.after?.status, 'left');
  const undo = cards.stage('undo', 'undo', { change: change.id }, false);
  assert.equal(cards.people({ query: 'Mira' })[0].status, 'left');
  approve(undo.id);
  assert.equal(cards.people({ query: 'Mira' })[0].status, 'active');
  assert.equal(cards.people({ query: 'Mira' })[0].manager, manager.id);
  const removal = cards.stage('remove-line', 'remove-reporting-line', { person: person.id }, false);
  approve(removal.id);
  assert.equal(cards.people({ query: 'Mira' })[0].manager, undefined);
  assert.equal(cards.history(person.id).length, 5);
  const batch = cards.stage('mail-batch', 'store-candidates', {
    candidates: Array.from({ length: 20 }, (_, i) => ({ email: 'fixture-' + i + '@example.org' })),
  }, false);
  assert.equal(cards.proposal(batch.id).changes.length, 20);
  assert.equal(cards.people({ query: 'fixture' }).length, 0);
});
