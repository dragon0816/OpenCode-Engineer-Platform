import { randomInt } from 'node:crypto';

const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const confirmationLifetime = 10 * 60_000;
type Entry<T> = { value: T; code: string; issuedAt: number; expires: number };

export class ConfirmationCodes<T> {
  private readonly pending = new Map<string, Entry<T>>();
  private readonly now: () => number;

  constructor(now = Date.now) { this.now = now; }

  issue(key: string, value: T) {
    const issuedAt = this.now();
    for (const [id, entry] of this.pending) if (entry.expires <= issuedAt) this.pending.delete(id);
    const code = Array.from({ length: 6 }, () => alphabet[randomInt(alphabet.length)]).join('');
    const entry = { value, code, issuedAt, expires: issuedAt + confirmationLifetime };
    this.pending.set(key, entry);
    return entry;
  }

  get(key: string) {
    const entry = this.pending.get(key);
    if (entry && entry.expires > this.now()) return entry;
    this.pending.delete(key);
  }

  active(now: number) {
    return [...this.pending].filter(([, entry]) => entry.expires > now);
  }

  consume(key: string, code: string, matches: (entry: Entry<T>) => boolean) {
    const entry = this.get(key);
    if (!entry || entry.code !== code || !matches(entry)) return;
    this.pending.delete(key);
    return entry.value;
  }
}
