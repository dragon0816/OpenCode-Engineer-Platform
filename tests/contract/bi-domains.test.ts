import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assignDomain, cardDomains, domainList, unclassified } from '../../packages/knowledge/src/bi/domains.ts';
import type { Card } from '../../packages/knowledge/src/snapshot.ts';

const domains = domainList(['Wireless', 'Robotics', { id: 'bench', label: '校準測試' }]);

test('BI auto assignment uses only verified quotes, with a reason for each outcome', () => {
  assert.deepEqual(assignDomain(domains, undefined, ['A Wireless measurement is present.']), { ...domains[0], basis: 'evidence' });
  assert.deepEqual(assignDomain(domains, undefined, ['完成校準測試並記錄。']), { ...domains[2], basis: 'evidence' });
  assert.deepEqual(assignDomain(domains, undefined, ['microWireless equipment']), { ...unclassified, basis: 'unclassified' });
  assert.deepEqual(assignDomain(domains, undefined, ['Wireless', 'Robotics']),
    { ...unclassified, basis: 'ambiguous', matches: ['Wireless', 'Robotics'] });
  assert.deepEqual(assignDomain(domains, domains[1], ['Wireless']), { ...domains[1], basis: 'hint' });
});

test('BI domain reads preserve AEP multi-domain values and unclassified legacy cards', () => {
  const card: Card = { id: 'test', type: 'record', key: 'test', title: 'Synthetic card', version: '1', fields: {} };
  assert.deepEqual(cardDomains(card), [unclassified]);
  assert.deepEqual(cardDomains({ ...card, fields: { domain: ['Wireless', 'Robotics'] } }), domains.slice(0, 2));
  assert.deepEqual(cardDomains({ ...card, fields: { application_folder: 'applications/demo' } }),
    domainList('applications/demo'));
  assert.deepEqual(cardDomains({ ...card, fields: { domain: 'Wireless' }, domainAssignment: { ...domains[1], basis: 'owner' } }),
    [domains[1]]);
});
