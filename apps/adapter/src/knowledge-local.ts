// Knowledge editions that are used only on this OEP (「在這台 OEP 使用」).
// A local edition is an ordinary reviewed publication in the knowledge database, so assistants choose, read and cite it
// like any installed edition. This file only records which editions the owner kept local: Git publishing does not
// commit them, and the UI labels them "local / not published" until the owner presses Publish for that review.
// It also remembers the publication time used by an offline export of a review that is not used or published yet,
// so a later local edition of that review is byte-identical to the exported one.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { identifier } from '../../../packages/knowledge/src/snapshot.ts';

export const knowledgeLocalFile = 'knowledge-local.json';

type State = { version: 1; localRevisions: Record<string, string[]>; exports: Record<string, string> };

const empty = (): State => ({ version: 1, localRevisions: {}, exports: {} });
const timestamp = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;

function parse(text: string): State {
  const value = JSON.parse(text) as Partial<State>;
  if (value?.version !== 1 || !value.localRevisions || typeof value.localRevisions !== 'object' || !value.exports || typeof value.exports !== 'object') {
    throw new Error('Local knowledge state is invalid');
  }
  const localRevisions: State['localRevisions'] = {};
  for (const [vault, revisions] of Object.entries(value.localRevisions)) {
    if (identifier.test(vault) && Array.isArray(revisions)) {
      localRevisions[vault] = revisions.filter((revision): revision is string => typeof revision === 'string' && identifier.test(revision));
    }
  }
  const exports: State['exports'] = {};
  for (const [review, at] of Object.entries(value.exports)) {
    if (identifier.test(review) && typeof at === 'string' && timestamp.test(at)) exports[review] = at;
  }
  return { version: 1, localRevisions, exports };
}

export class LocalKnowledgeEditions {
  private readonly path: string;

  constructor(root: string) {
    this.path = join(root, knowledgeLocalFile);
  }

  private read(): State {
    if (!existsSync(this.path)) return empty();
    // An unreadable file must not hide a local edition from Git publishing silently, so it fails closed.
    return parse(readFileSync(this.path, 'utf8'));
  }

  private write(state: State) {
    mkdirSync(dirname(this.path), { recursive: true });
    const temporary = this.path + '.tmp';
    writeFileSync(temporary, JSON.stringify(state, null, 2) + '\n');
    renameSync(temporary, this.path);
  }

  isLocal(vault: string, revision: string | undefined) {
    return revision !== undefined && Boolean(this.read().localRevisions[vault]?.includes(revision));
  }

  /** Recorded before the publication is written, so a crash never leaves an unmarked local edition. */
  markLocal(vault: string, revision: string) {
    const state = this.read();
    const revisions = state.localRevisions[vault] ?? [];
    if (revisions.includes(revision)) return;
    state.localRevisions[vault] = [...revisions, revision];
    this.write(state);
  }

  /** Publish turns a local edition into a published one. */
  clearLocal(vault: string, revision: string) {
    const state = this.read();
    const revisions = state.localRevisions[vault];
    if (!revisions?.includes(revision)) return;
    state.localRevisions[vault] = revisions.filter(item => item !== revision);
    if (!state.localRevisions[vault].length) delete state.localRevisions[vault];
    this.write(state);
  }

  exportedAt(review: string) {
    return this.read().exports[review];
  }

  /** Pins the publication time of an offline export made before the review was used or published. */
  recordExport(review: string, at: string) {
    const state = this.read();
    if (state.exports[review]) return;
    state.exports[review] = at;
    this.write(state);
  }
}
