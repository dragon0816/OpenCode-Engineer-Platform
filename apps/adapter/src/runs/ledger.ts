import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { atRepo } from '../../../launcher/src/paths.ts';
import { HttpError } from '../http/errors.ts';
import type { RunRecord, RunState, WorkflowRound } from '../../../../packages/contracts/src/run.ts';

const transitions: Record<RunState, RunState[]> = {
  accepted: ['running', 'failed', 'cancelled', 'indeterminate'],
  running: ['running', 'awaiting_permission', 'background', 'failed', 'cancelled', 'indeterminate', 'verified'],
  awaiting_permission: ['running', 'failed', 'cancelled', 'indeterminate'],
  background: ['running', 'failed', 'cancelled', 'indeterminate', 'verified'],
  indeterminate: ['running', 'failed', 'cancelled', 'verified'],
  cancelled: [],
  failed: [],
  verified: [],
};

export const runLedgerVersion = 1;
export const telegramChatLedgerVersion = 3;
export const modelNotesVersion = 13;
export const capabilitiesVersion = 14;
export const workflowRunsVersion = 15;
export const workflowFormsVersion = 16;
export const shareInstallationsVersion = 17;
export const businessCardsVersion = 18;
export const capabilityRevisionsVersion = 19;
export const cursorAgentVersion = 20;
export const assistantSettingsVersion = 21;
export const projectFoldersVersion = 22;
export const webToolsVersion = 23;
export const externalHelperLimitsVersion = 24;
export const workbookCapabilityVersion = 25;
export const projectSettingsVersion = 26;
export const pluginIntakeVersion = 27;
export const pluginEventsVersion = 28;
export const scheduledTasksVersion = 29;
export const kbGitVersion = 30;
export const projectLocationsVersion = 31;
export const geminiCliVersion = 32;
export const attentionVersion = 33;
export const projectsRootVersion = 34;
export const hostGrantsVersion = 35;
export const terminalProjectChangesVersion = 36;
export const routedMessagesVersion = 37;
export const sessionModelUpdatesVersion = 38;
export const agentOrchestrationVersion = 39;
export const chatWorkflowPreviewsVersion = 40;
export const projectAclPendingVersion = 41;
export const antigravityCliVersion = 42;
export const modelPickerVersion = 43;
export const orchestrationChoicesVersion = 44;
export const agentPluginsVersion = 45;
export const agentPluginBindingsVersion = 46;
export const agentPluginInstallKeysVersion = 47;
export const subagentRunsVersion = 48;
export const agentKindsVersion = 49;
export const projectComputersVersion = 50;
export const copilotCliVersion = 51;
export const agentAppReadsVersion = 52;
export const webLedgerVersion = agentAppReadsVersion;
type WebMigration = { version: number; migrate: (db: DatabaseSync, version: number) => void; verify: (db: DatabaseSync) => void };

export class Ledger {
  protected readonly db: DatabaseSync;

  constructor(file: string, web?: WebMigration) {
    this.db = new DatabaseSync(file);
    try {
      this.migrate(file, web);
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  private migrate(file: string, web?: WebMigration) {
    const expectedVersion = web?.version ?? runLedgerVersion;
    const current = () => {
      const version = Number(this.db.prepare('PRAGMA user_version').get()?.user_version);
      if (version > expectedVersion) throw new Error('執行紀錄資料庫版本比程式新。請使用新版程式或先回退資料。');
      if (version < 0) throw new Error('執行紀錄資料庫版本無效。');
      return version;
    };
    const version = current();
    this.db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 4000;');
    if (version === expectedVersion) {
      web?.verify(this.db);
      return;
    }
    if (web && version === 1) this.db.prepare('VACUUM INTO ?').run(`${file}.before-v2-${Date.now()}`);
    this.transaction(() => {
      const version = current();
      if (version === 0) {
        this.db.exec(readFileSync(atRepo('apps/adapter/migrations/001_runs.sql'), 'utf8'));
        this.db.exec(`PRAGMA user_version = ${runLedgerVersion}`);
      }
      if (web && version < 2) {
        this.db.exec(readFileSync(atRepo('apps/adapter/migrations/002_attachments.sql'), 'utf8'));
      }
      if (web && version < expectedVersion) {
        web.migrate(this.db, version);
        web.verify(this.db);
        this.db.exec(`PRAGMA user_version = ${expectedVersion}`);
      }
    });
  }

  protected transaction<T>(work: () => T) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const value = work();
      this.db.exec('COMMIT');
      return value;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  private append(run: RunRecord) {
    this.db.prepare('INSERT INTO run_events(run_id, at, state, record) VALUES(?, ?, ?, ?)')
      .run(run.id, Date.now(), run.state, JSON.stringify(run));
  }

  create(run: RunRecord) {
    return this.transaction(() => this.insert(run));
  }

  protected insert(run: RunRecord) {
    if (run.state !== 'accepted') throw new Error('A new run must be accepted');
    this.db.prepare('INSERT INTO runs VALUES(?, ?, ?)').run(run.id, run.state, JSON.stringify(run));
    this.append(run);
    return run;
  }

  get(id: string) {
    const result = this.db.prepare('SELECT record FROM runs WHERE id = ?').get(id);
    if (!result) throw new Error('Unknown run');
    return JSON.parse(String(result.record)) as RunRecord;
  }

  change(id: string, state: RunState, patch: Partial<Omit<RunRecord, 'id' | 'state'>> = {}) {
    return this.transaction(() => {
      const previous = this.get(id);
      if (!transitions[previous.state].includes(state)) throw new Error('Invalid run state transition');
      const updated: RunRecord = { ...previous, ...patch, state };
      this.db.prepare('UPDATE runs SET state = ?, record = ? WHERE id = ?').run(state, JSON.stringify(updated), id);
      this.append(updated);
      return updated;
    });
  }

  recordWorkflowRound(id: string, group: string, round: WorkflowRound, at = Date.now()) {
    return this.transaction(() => {
      const run = this.get(id);
      if (run.state !== 'running' && run.state !== 'awaiting_permission') return;
      run.workflowRounds = [...run.workflowRounds ?? [], { ...round, group, at }];
      // The outcomes belong to the turn's transcript. Keep phase timing history for actual state transitions.
      this.db.prepare('UPDATE runs SET record = ? WHERE id = ?').run(JSON.stringify(run), id);
      return run;
    });
  }

  markProjectMemoryUpdate(id: string, update: RunRecord['projectMemoryUpdate']) {
    const run = this.get(id);
    if (!run.projectMemory || run.projectMemoryUpdate || run.projectMemorySettled) return;
    if (update) run.projectMemoryUpdate = update;
    else run.projectMemorySettled = true;
    this.db.prepare('UPDATE runs SET record = ? WHERE id = ?').run(JSON.stringify(run), id);
  }

  recordProjectMemory(id: string, projectMemory: NonNullable<RunRecord['projectMemory']>) {
    const run = this.get(id);
    if (run.state !== 'running' && run.state !== 'awaiting_permission' && run.state !== 'background') return;
    run.projectMemory = projectMemory;
    this.db.prepare('UPDATE runs SET record = ? WHERE id = ?').run(JSON.stringify(run), id);
  }

  /**
   * Records what became known about a turn's message after the turn was closed: OpenCode never received it, it arrived
   * after all, or the owner took it back into the composer. The state of a closed turn never changes.
   */
  amendClosed(id: string, patch: Partial<Pick<RunRecord, 'unsubmitted' | 'restored' | 'errors'>>) {
    return this.transaction(() => {
      const previous = this.get(id);
      if (previous.state !== 'failed' && previous.state !== 'cancelled') throw new Error('Only a closed run can be amended');
      const updated: RunRecord = { ...previous, ...patch };
      this.db.prepare('UPDATE runs SET record = ? WHERE id = ?').run(JSON.stringify(updated), id);
      this.append(updated);
      return updated;
    });
  }

  /**
   * The owner's answer to a helper turn's request to read a path outside the project. It is recorded on the finished
   * turn that asked, once; the turn's state does not change.
   */
  decidePathRequest(id: string, path: string, decision: 'allowed' | 'denied', withinTransaction = false) {
    const decide = () => {
      const previous = this.get(id);
      const request = previous.external?.pathRequest;
      // A second answer to the same card, even one racing the first, is a conflict for the page to refresh.
      if (!request || request.path !== path || request.decision) throw new HttpError(409, 'external-path-request-missing');
      const updated: RunRecord = { ...previous, external: { ...previous.external!, pathRequest: { ...request, decision } } };
      this.db.prepare('UPDATE runs SET record = ? WHERE id = ?').run(JSON.stringify(updated), id);
      this.append(updated);
      return updated;
    };
    return withinTransaction ? decide() : this.transaction(decide);
  }

  /**
   * Records a Gateway turn's request to use a path outside the project (owner decision 2026-12-10), once per turn. False
   * when the turn already asked about another path or kind, or no longer runs.
   */
  askOutsidePath(id: string, path: string, access: 'read' | 'write') {
    return this.transaction(() => {
      const previous = this.get(id);
      if (previous.state !== 'running' && previous.state !== 'awaiting_permission') return false;
      if (previous.pathRequest) return previous.pathRequest.path === path && previous.pathRequest.access === access;
      const updated: RunRecord = { ...previous, pathRequest: { path, access } };
      this.db.prepare('UPDATE runs SET record = ? WHERE id = ?').run(JSON.stringify(updated), id);
      this.append(updated);
      return true;
    });
  }

  /**
   * The owner's answer to a Gateway turn's outside-path request. It is recorded on the turn that asked, once; a second
   * answer, even one racing the first, is a conflict (409). Called inside the transaction that accepts the follow-up turn.
   */
  decideOutsidePath(id: string, path: string, decision: 'allowed' | 'denied', withinTransaction = false) {
    const decide = () => {
      const previous = this.get(id);
      const request = previous.pathRequest;
      if (!request || request.path !== path || request.decision) throw new HttpError(409, 'outside-path-request-missing');
      const updated: RunRecord = { ...previous, pathRequest: { ...request, decision } };
      this.db.prepare('UPDATE runs SET record = ? WHERE id = ?').run(JSON.stringify(updated), id);
      this.append(updated);
      return updated;
    };
    return withinTransaction ? decide() : this.transaction(decide);
  }

  /**
   * Records a Gateway turn's request to run a command past the terminal's scope (owner decision 2026-12-16), once per
   * turn. False when the turn already asked about another command, or no longer runs.
   */
  askCommand(id: string, request: Omit<NonNullable<RunRecord['commandRequest']>, 'decision'>) {
    return this.transaction(() => {
      const previous = this.get(id);
      if (previous.state !== 'running' && previous.state !== 'awaiting_permission') return false;
      if (previous.commandRequest) return previous.commandRequest.key === request.key;
      const updated: RunRecord = { ...previous, commandRequest: { ...request } };
      this.db.prepare('UPDATE runs SET record = ? WHERE id = ?').run(JSON.stringify(updated), id);
      this.append(updated);
      return true;
    });
  }

  /**
   * The owner's answer to a command request, recorded on the turn that asked, once; a second answer, even one racing the
   * first, is a conflict (409). Called inside the transaction that accepts the follow-up turn.
   */
  decideCommand(id: string, decision: 'allowed' | 'denied', withinTransaction = false) {
    const decide = () => {
      const previous = this.get(id);
      const request = previous.commandRequest;
      if (!request || request.decision) throw new HttpError(409, 'terminal-request-missing');
      const updated: RunRecord = { ...previous, commandRequest: { ...request, decision } };
      this.db.prepare('UPDATE runs SET record = ? WHERE id = ?').run(JSON.stringify(updated), id);
      this.append(updated);
      return updated;
    };
    return withinTransaction ? decide() : this.transaction(decide);
  }

  history(id: string) {
    return this.db.prepare('SELECT record FROM run_events WHERE run_id = ? ORDER BY sequence').all(id)
      .map((row) => JSON.parse(String(row.record)) as RunRecord);
  }

  timeline(id: string) {
    return this.db.prepare('SELECT at,state FROM run_events WHERE run_id=? ORDER BY sequence').all(id);
  }

  close() { this.db.close(); }
}
