// Export of the approved business card contacts as vCard 3.0 (RFC 2426, read by Outlook, Google and phones) and as
// UTF-8 CSV for Excel. Only people that an approved proposal created are stored, so every row here is approved.
import { cardFields } from './business-card-store.ts';

export type Contact = Partial<Record<typeof cardFields[number], string>> & { id: string; status: 'active' | 'left';
  status_date?: string; manager?: string };

const text = (value: string | undefined) => (value ?? '').replace(/\r\n?/g, '\n').trim();

/** RFC 2426 text value: backslash, comma, semicolon and newlines are escaped. */
function escapeValue(value: string | undefined) {
  return text(value).replace(/\\/g, '\\\\').replace(/,/g, '\\,').replace(/;/g, '\\;').replace(/\n/g, '\\n');
}

/** Folds a content line at 75 octets without splitting a UTF-8 character. */
function fold(line: string) {
  const parts: string[] = [];
  let current = '';
  let bytes = 0;
  for (const character of line) {
    const size = Buffer.byteLength(character);
    if (bytes + size > (parts.length ? 74 : 75)) {
      parts.push(current);
      current = '';
      bytes = 0;
    }
    current += character;
    bytes += size;
  }
  parts.push(current);
  return parts.join('\r\n ');
}

function displayName(person: Contact) {
  return text(person.name) || text(person.romanised_name) || text(person.email) || text(person.company) || person.id;
}

export function contactsVCard(people: readonly Contact[]) {
  const names = new Map(people.map(person => [person.id, displayName(person)]));
  return people.map(person => {
    const lines = ['BEGIN:VCARD', 'VERSION:3.0', `FN:${escapeValue(displayName(person))}`, `N:${escapeValue(displayName(person))};;;;`];
    const add = (name: string, value: string | undefined) => { if (text(value)) lines.push(`${name}:${escapeValue(value)}`); };
    if (text(person.romanised_name) && text(person.romanised_name) !== text(person.name)) add('NICKNAME', person.romanised_name);
    const organisation = [person.company, person.business_group || person.division, person.department].map(escapeValue);
    while (organisation.length && !organisation.at(-1)) organisation.pop();
    if (organisation.length) lines.push('ORG:' + organisation.join(';'));
    add('TITLE', person.title);
    add('TEL;TYPE=WORK,VOICE', text(person.phone) && (text(person.ext) ? `${text(person.phone)} ext. ${text(person.ext)}` : person.phone));
    add('TEL;TYPE=CELL,VOICE', person.mobile);
    add('TEL;TYPE=WORK,FAX', person.fax);
    add('EMAIL;TYPE=INTERNET,WORK', person.email);
    if (text(person.address)) lines.push(`ADR;TYPE=WORK:;;${escapeValue(person.address)};;;;`);
    add('URL', person.website);
    const manager = person.manager && names.get(person.manager);
    const notes = [text(person.notes), manager && `Manager: ${manager}`,
      person.status === 'left' && `Left${person.status_date ? ' ' + text(person.status_date) : ''}`].filter(Boolean).join('\n');
    add('NOTE', notes);
    add('UID', person.id);
    lines.push('END:VCARD');
    return lines.map(fold).join('\r\n');
  }).join('\r\n') + (people.length ? '\r\n' : '');
}

const csvColumns = [...cardFields, 'status', 'status_date', 'manager'] as const;

/** A cell Excel would read as a formula gets a leading apostrophe (OWASP CSV injection guidance). */
function csvCell(value: string) {
  const safe = /^[=+\-@\t\r]/.test(value) ? "'" + value : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function contactsCsv(people: readonly Contact[]) {
  const names = new Map(people.map(person => [person.id, displayName(person)]));
  const rows = people.map(person => csvColumns.map(column => csvCell(column === 'manager'
    ? person.manager ? names.get(person.manager) ?? '' : '' : text(person[column as keyof Contact] as string | undefined))));
  // The byte order mark lets Excel open the UTF-8 file with Chinese text intact.
  return '\uFEFF' + [csvColumns.join(','), ...rows.map(row => row.join(','))].join('\r\n') + '\r\n';
}
