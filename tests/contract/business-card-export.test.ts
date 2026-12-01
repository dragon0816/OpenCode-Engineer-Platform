import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { contactsCsv, contactsVCard } from '../../apps/adapter/src/runs/business-card-export.ts';
import { WebStore } from '../../apps/adapter/src/runs/web-store.ts';

test('approved business card contacts export as vCard and CSV; pending proposals are not exported', () => {
  mkdirSync(join(process.cwd(), '.phase0/tmp'), { recursive: true });
  const root = mkdtempSync(join(process.cwd(), '.phase0/tmp', 'card-export-'));
  const store = new WebStore(join(root, 'web.sqlite'));
  try {
    const cards = store.businessCards();
    const approved = cards.stage('run-a', 'add-card', { candidates: [
      { name: '王小明', romanised_name: 'Ming Wang', company: 'Example Instruments; Ltd', department: 'Test, Lab', title: 'Engineer',
        phone: '+886-2-1234-5678', ext: '301', mobile: '0912-345-678', email: 'ming@example.invalid',
        address: '1 Synthetic Road\nTaipei', notes: '=HYPERLINK("http://example.invalid")' },
      { name: 'Ada Lee', company: 'Example Instruments; Ltd', email: 'ada@example.invalid' },
    ] }, false);
    cards.decide(approved.id, 'approve');
    cards.stage('run-b', 'add-card', { candidates: [{ name: 'Pending Person', email: 'pending@example.invalid' }] }, false);
    const people = cards.contacts();
    assert.deepEqual(people.map(person => person.name).sort(), ['Ada Lee', '王小明']);

    const vcard = contactsVCard(people);
    const cardsOut = vcard.split('BEGIN:VCARD').slice(1);
    assert.equal(cardsOut.length, 2);
    assert.ok(vcard.endsWith('END:VCARD\r\n'));
    assert.equal(vcard.includes('Pending Person'), false);
    // Folded lines are at most 75 octets and continue with a space.
    for (const line of vcard.split('\r\n')) assert.ok(Buffer.byteLength(line) <= 75, line);
    const unfolded = vcard.replace(/\r\n /g, '');
    assert.match(unfolded, /\r\nFN:王小明\r\n/);
    assert.match(unfolded, /\r\nNICKNAME:Ming Wang\r\n/);
    assert.match(unfolded, /\r\nORG:Example Instruments\\; Ltd;;Test\\, Lab\r\n/);
    assert.match(unfolded, /\r\nTEL;TYPE=WORK,VOICE:\+886-2-1234-5678 ext\. 301\r\n/);
    assert.match(unfolded, /\r\nTEL;TYPE=CELL,VOICE:0912-345-678\r\n/);
    assert.match(unfolded, /\r\nEMAIL;TYPE=INTERNET,WORK:ming@example\.invalid\r\n/);
    assert.match(unfolded, /\r\nADR;TYPE=WORK:;;1 Synthetic Road\\nTaipei;;;;\r\n/);
    assert.match(unfolded, /\r\nNOTE:=HYPERLINK\("http:\/\/example\.invalid"\)\r\n/);

    const csv = contactsCsv(people);
    assert.ok(csv.startsWith('\uFEFFname,romanised_name,company,'));
    const lines = csv.slice(1).trimEnd().split('\r\n');
    // Rows end with CRLF; the address line break stays inside its quoted cell.
    assert.equal(lines.length, 3, 'header and two contacts');
    const ming = csv.slice(csv.indexOf('王小明'));
    // Text Excel would run as a formula gets a leading apostrophe; commas, quotes and newlines are quoted.
    assert.match(ming, /,"'\+886-2-1234-5678",|,'\+886-2-1234-5678,/);
    assert.match(ming, /"'=HYPERLINK\(""http:\/\/example\.invalid""\)"/);
    assert.match(ming, /"Example Instruments; Ltd"|Example Instruments; Ltd/);
    assert.match(ming, /"1 Synthetic Road\nTaipei"/);
    assert.match(csv, /,active,,\r\n/);
    assert.equal(contactsVCard([]), '');
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});
