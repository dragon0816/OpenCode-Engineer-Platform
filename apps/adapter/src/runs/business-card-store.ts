// Contact fields, identity matching, reporting lines, status and undo adapted from AEP
// src/capabilities/business_cards/{contracts,names,store}.py.
// Source: dragon0816/agentic-engineering-platform@861d0c0ca0813073f3944d4aff88818980beff2a
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { HttpError } from '../http/errors.ts';
import { objectRecord } from '../opencode/tool-transport.ts';
import { uuid } from './attachments.ts';

export const cardFields = [
  'name', 'romanised_name', 'company', 'company_tax_id', 'business_group', 'division', 'department',
  'title', 'honorific', 'phone', 'ext', 'mobile', 'fax', 'email', 'address', 'website', 'notes',
] as const;
export const maxCardCandidates = 20;
type LineEvidence = 'user' | 'signature' | 'email_content' | 'title_inference';
type Person = Partial<Record<typeof cardFields[number], string>> & { status: 'active' | 'left'; status_date?: string;
  status_reason?: string; manager?: string; manager_evidence?: LineEvidence; manager_reference?: string };
type PersonRow = { id: string; revision: number; data: string | null };
type Change = { id: string; revision: number; before: Person | null; after: Person | null };
type Proposal = { id: string; operation: string; status: 'pending' | 'approved' | 'rejected'; changes: string; created_at: number };
type History = { id: string; proposal_id: string; person_id: string; revision: number; before_data: string | null; after_data: string | null };
export const cardInputError = () => new HttpError(422, 'business-card-input');
const stale = () => new HttpError(409, 'business-card-stale');
const key = (value?: string) => (value ?? '').normalize('NFKC').toLowerCase().replace(/[\p{P}\s]/gu, '');
const parse = (data: string | null): Person | null => data === null ? null : JSON.parse(data);
const serialize = (data: Person | null) => data === null ? null : JSON.stringify(data);

function fields(input: unknown, edit = false) {
  const row = objectRecord(input);
  if (!row) throw cardInputError();
  const result: Partial<Record<typeof cardFields[number], string>> = {};
  for (const field of cardFields) {
    const value = row[field];
    if (value === undefined) continue;
    if (typeof value !== 'string' || !value.isWellFormed() || value.length > 600 || /[\u0000-\u0008\u000e-\u001f]/.test(value)) {
      throw cardInputError();
    }
    const trimmed = value.trim();
    if (field === 'email' && trimmed && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) throw cardInputError();
    if (edit || trimmed) result[field] = trimmed;
  }
  return result;
}

function view(row: Proposal) {
  const { changes, ...rest } = row;
  return { ...rest, changes: JSON.parse(changes) as Change[] };
}

function optionalText(value: unknown, max: number) {
  if (value == null || value === '') return undefined;
  if (typeof value !== 'string' || value.length > max || !value.isWellFormed()) throw cardInputError();
  return value.trim() || undefined;
}

export class BusinessCards {
  readonly #db: DatabaseSync;
  readonly #transaction: <T>(work: () => T) => T;

  constructor(db: DatabaseSync, transaction: <T>(work: () => T) => T) {
    this.#db = db;
    this.#transaction = transaction;
  }

  static verify(db: DatabaseSync) {
    db.prepare('SELECT id, revision, data FROM business_card_people LIMIT 0');
    db.prepare('SELECT id, run_key, operation, status, changes, created_at, decided_at FROM business_card_proposals LIMIT 0');
    db.prepare('SELECT id, proposal_id, person_id, revision, before_data, after_data FROM business_card_history LIMIT 0');
  }

  private person(id: unknown) {
    if (typeof id !== 'string' || !uuid.test(id)) throw cardInputError();
    const row = this.#db.prepare('SELECT * FROM business_card_people WHERE id=?').get(id) as PersonRow | undefined;
    if (!row?.data) throw cardInputError();
    return { id, revision: row.revision, before: parse(row.data)! };
  }

  private rows() {
    return (this.#db.prepare('SELECT * FROM business_card_people WHERE data IS NOT NULL ORDER BY id').all() as PersonRow[])
      .map(({ data, ...row }) => ({ ...row, ...parse(data)! }));
  }

  people(input: Record<string, unknown>, limit = 50) {
    if (input.query != null && typeof input.query !== 'string' || input.company != null && typeof input.company !== 'string' ||
        input.status != null && !['', 'active', 'left'].includes(String(input.status))) throw cardInputError();
    const query = key(input.query as string | undefined);
    const company = key(input.company as string | undefined);
    const matches = this.rows().filter(person => (!input.status || person.status === input.status) &&
      (!company || key(person.company).includes(company)) &&
      (!query || cardFields.some(field => key(person[field]).includes(query))));
    return matches.slice(0, limit);
  }

  /** Every stored contact, in a stable order, for export. */
  contacts() {
    return this.rows().map(({ revision: _revision, ...person }) => person);
  }

  history(person?: unknown, change?: unknown) {
    if (person && (typeof person !== 'string' || !uuid.test(person))) throw cardInputError();
    if (change && (typeof change !== 'string' || !uuid.test(change))) throw cardInputError();
    const rows = this.#db.prepare(`SELECT h.*, p.operation, p.decided_at FROM business_card_history h
      JOIN business_card_proposals p ON p.id=h.proposal_id WHERE (? IS NULL OR h.person_id=?) AND (? IS NULL OR h.id=?)
      ORDER BY h.rowid DESC LIMIT 50`)
      .all(person as string || null, person as string || null, change as string || null, change as string || null) as History[];
    return rows.map(({ before_data, after_data, ...row }) => ({ ...row, before: parse(before_data), after: parse(after_data) }));
  }

  proposals() {
    return (this.#db.prepare(`SELECT id, operation, status, changes, created_at FROM business_card_proposals
      ORDER BY status <> 'pending', created_at DESC, id DESC LIMIT 25`).all() as Proposal[]).map(view);
  }

  proposal(id: string) {
    const row = this.#db.prepare('SELECT id, operation, status, changes, created_at FROM business_card_proposals WHERE id=?')
      .get(id) as Proposal | undefined;
    if (!row) throw stale();
    return view(row);
  }

  private add(items: unknown) {
    if (!Array.isArray(items) || !items.length || items.length > maxCardCandidates) throw cardInputError();
    const people = this.rows();
    const changes = new Map<string, Change>();
    for (const item of items) {
      const data = fields(item);
      if (!data.name && !data.romanised_name && !data.email) throw cardInputError();
      const email = data.email?.toLowerCase();
      const identity = (person: Person) => Boolean(email && person.email?.toLowerCase() === email ||
        data.company && key(data.company) === key(person.company) &&
        (!email || !person.email) && [data.name, data.romanised_name].some(name =>
          name && [person.name, person.romanised_name].some(other => other && key(name) === key(other))));
      const staged = [...changes.values()].find(change => change.after && identity(change.after));
      if (staged) { Object.assign(staged.after!, data); continue; }
      const matches = people.filter(identity);
      if (matches.length > 1) throw cardInputError();
      const existing = matches[0];
      const current = existing && this.person(existing.id);
      const proposal: Change = current ? { ...current, after: { ...current.before, ...data } }
        : { id: randomUUID(), revision: 0, before: null, after: { status: 'active', ...data } };
      changes.set(proposal.id, proposal);
    }
    return [...changes.values()];
  }

  private changes(operation: string, input: Record<string, unknown>): Change[] {
    if (['add-card', 'add-from-signature', 'store-candidates'].includes(operation)) return this.add(input.candidates);
    if (operation === 'undo') {
      const history = this.history(input.person, input.change)[0];
      if (!history) throw cardInputError();
      const row = this.#db.prepare('SELECT * FROM business_card_people WHERE id=?').get(history.person_id) as PersonRow | undefined;
      if (!row || row.revision !== history.revision) throw stale();
      return [{ id: row.id, revision: row.revision, before: parse(row.data), after: history.before }];
    }
    const current = this.person(input.person);
    const after = { ...current.before };
    switch (operation) {
      case 'edit-person': Object.assign(after, fields(input.fields, true)); break;
      case 'set-status': {
        if (input.status !== 'active' && input.status !== 'left') throw cardInputError();
        after.status = input.status;
        const date = optionalText(input.effective_date, 10);
        if (date) {
          const parsed = new Date(date);
          if (!/^\d{4}-\d\d-\d\d$/.test(date) || !Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) {
            throw cardInputError();
          }
        }
        after.status_date = date;
        after.status_reason = optionalText(input.reason, 200);
        break;
      }
      case 'set-reporting-line': {
        const evidence = input.evidence_kind ?? 'user';
        if (!['user', 'signature', 'email_content', 'title_inference'].some(value => evidence === value)) throw cardInputError();
        after.manager = this.person(input.manager).id;
        after.manager_evidence = evidence as LineEvidence;
        after.manager_reference = optionalText(input.evidence_ref, 400);
        break;
      }
      case 'remove-reporting-line':
        delete after.manager;
        delete after.manager_evidence;
        delete after.manager_reference;
        break;
      default: throw cardInputError();
    }
    return [{ ...current, after }];
  }

  private validate(changes: Change[]) {
    const people = new Map<string, Person>(this.rows().map(({ id, revision: _revision, ...person }) => [id, person]));
    for (const { id, after } of changes) {
      if (after) people.set(id, after);
      else people.delete(id);
    }
    const emails = new Set<string>();
    for (const [id, person] of people) {
      if (!person.name && !person.romanised_name && !person.email) throw cardInputError();
      if (person.email) {
        const email = person.email.toLowerCase();
        if (emails.has(email)) throw stale();
        emails.add(email);
      }
      const seen = new Set([id]);
      for (let manager = person.manager; manager; manager = people.get(manager)?.manager) {
        if (seen.has(manager) || !people.has(manager)) throw stale();
        seen.add(manager);
      }
    }
  }

  stage(runKey: string, operation: string, input: Record<string, unknown>, preview: boolean) {
    return this.#transaction(() => {
      const old = this.#db.prepare('SELECT id FROM business_card_proposals WHERE run_key=?').get(runKey);
      if (old) return { id: String(old.id) };
      const changes = this.changes(operation, input);
      this.validate(changes);
      const id = randomUUID();
      if (!preview) this.#db.prepare(`INSERT INTO business_card_proposals (id, run_key, operation, status, changes, created_at)
          VALUES (?, ?, ?, 'pending', ?, ?)`).run(id, runKey, operation, JSON.stringify(changes), Date.now());
      return { id };
    });
  }

  decide(id: unknown, action: unknown) {
    if (typeof id !== 'string' || !uuid.test(id) || action !== 'approve' && action !== 'reject') throw cardInputError();
    return this.#transaction(() => {
      const proposal = this.proposal(id);
      if (proposal.status !== 'pending') throw stale();
      if (action === 'approve') {
        for (const change of proposal.changes) {
          const current = this.#db.prepare('SELECT revision FROM business_card_people WHERE id=?').get(change.id);
          if ((current?.revision ?? 0) !== change.revision) throw stale();
        }
        this.validate(proposal.changes);
        for (const change of proposal.changes) {
          const revision = change.revision + 1;
          this.#db.prepare(`INSERT INTO business_card_people VALUES (?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET revision=excluded.revision, data=excluded.data`)
            .run(change.id, revision, serialize(change.after));
          this.#db.prepare('INSERT INTO business_card_history VALUES (?, ?, ?, ?, ?, ?)')
            .run(randomUUID(), id, change.id, revision, serialize(change.before), serialize(change.after));
        }
      }
      this.#db.prepare('UPDATE business_card_proposals SET status=?, decided_at=? WHERE id=?')
        .run(action === 'approve' ? 'approved' : 'rejected', Date.now(), id);
      return this.proposal(id);
    });
  }
}
