export type RunState = 'accepted' | 'running' | 'awaiting_permission' | 'background' | 'failed' | 'indeterminate' | 'verified' | 'cancelled';

export type FileIdentity = { device: string; inode: string; created: string; modified: string; changed: string; bytes: number; sha256: string };
export type FileDigest = { path: string; sha256: string; bytes: number; identity?: FileIdentity };

export type HelperTurnTiming = {
  totalMs: number;
  queueMs: number;
  projectMs: number;
  pendingMs: number;
  attachmentsMs: number;
  copyMs: number;
  preflightMs: number;
  webSearchMs: number;
  spawnToOutputMs?: number;
  cliMs?: number;
  collectMs: number;
  proposalMs: number;
};

export type ModelCall = {
  request: number;
  status: number;
  upstreamStatus: number | null;
  elapsedMs: number;
  error?: 'cancelled' | 'timeout' | 'transport' | 'local-gateway-restarting' | 'invalid-completion';
  /** Why the relay could not use the completion (fixed codes, no upstream text), or how it handled its tool calls. */
  issue?: 'stream-limit' | 'text-limit' | 'frame-limit' | 'invalid-json' | 'invalid-utf8' | 'error-frame' | 'invalid-frame' |
    'incomplete' | 'content-type' | 'scope-changed' | 'scope-missing' | 'scope-nonce' | 'scope-request' |
    'tool-calls-dropped' | 'tool-arguments-rejected' | 'invalid-model' | 'context-too-long';
  output?: 'text' | 'tool' | 'empty';
  finishReason?: string;
  tokens?: { prompt: number; completion: number; total: number };
  /** Time from sending the request upstream to its first response bytes. */
  firstByteMs?: number;
  /** Estimated prompt tokens of the request as sent upstream, by part (sizes only, never content). */
  prompt?: PromptSize;
  /** The run the request belonged to (scoped relay only; null when it matched no running turn). */
  turn?: string | null;
  /** What the history of this request held and left out (counts and run IDs only, never content). */
  context?: RequestContext;
};

/**
 * The history one model request carried (context manifest, 2026-12-10). Turn ordinals count the owner turns of the
 * conversation's OpenCode session from 1; merged messages and helper exchanges are not in that session and are counted
 * on their own. Counts, ordinals and run IDs only: no message text, file names or paths.
 */
export type RequestContext = {
  /** Messages of earlier turns kept by the history window (owner, assistant and tool messages). */
  history: number;
  /** Earlier owner turns kept. */
  turns: number;
  firstTurn?: number;
  lastTurn?: number;
  currentTurn: number;
  firstRun?: string;
  lastRun?: string;
  /** Earlier owner turns and messages the history window left out, and the limit that stopped it. */
  droppedTurns: number;
  droppedMessages: number;
  cap?: 'messages' | 'bytes';
  /** Tool calls and tool results among the kept history messages. */
  toolMessages: number;
  /** Messages the owner sent during this turn that this request carried. */
  merged: number;
  /** Turns external helpers answered, inserted into this request, and their characters. */
  helperTurns: number;
  helperChars: number;
};

/** One block of a turn's appended context: its size in characters and estimated tokens. */
export type ContextBlock = { chars: number; tokens: number };

/**
 * What a Gateway turn's model calls received, for diagnosis (owner decision 2026-12-10). It holds sizes, counts, run IDs
 * and the session ID only, never message text, file names or paths, so the owner can share it as it is.
 */
export type ContextManifest = {
  version: 1;
  session: string;
  run: string;
  /** The owner's history limits the turn used. */
  limits: { recentMessages: number; historyBytes: number };
  /** The turn's appended context, by block. */
  blocks: {
    /** Sent again with every turn: assistant instructions, guidance, earlier attachments and delegations, Workflows. */
    standing: ContextBlock;
    /** Delegation results given in full to this turn. */
    delegationResults: ContextBlock & { count: number };
    /** Earlier delegations listed in the standing block. */
    delegationList: ContextBlock & { count: number };
    projectMemory: ContextBlock & { injected: boolean };
    /** Attachments of earlier messages listed by ID, and attachments of this message. */
    attachments: { listed: number; current: number };
  };
  /** One entry per model call, with the existing prompt size estimate. */
  calls: ({ request: number; prompt?: PromptSize } & Partial<RequestContext>)[];
};

export type PromptSize = { system: number; tools: number; toolCount: number; history: number; turn: number; attachments: number; total: number };

/** Phase timings of one chat turn (names, counts and durations only). */
export type TurnTiming = {
  totalMs: number;
  /** Accepted until execution started (waiting behind the session's previous turn or the model seat). */
  queueMs: number;
  /** Named steps in milliseconds: preparation before the prompt is sent, the model loop, and the work after it. */
  phases: Record<string, number>;
  modelMs: number;
  modelCalls: number;
  toolMs: number;
  toolCalls: number;
  firstTokenMs?: number;
  /** Total time outside model calls and OEP tool runs. */
  overheadMs: number;
  /** Time inside the model loop outside model calls and OEP tool runs. */
  loopOverheadMs: number;
  /** The first model request's estimated prompt size. */
  prompt?: PromptSize;
  /** OEP tool runs in order; `repeated` was an identical lookup answered from its first result. */
  tools: { name: string; ms: number; outcome: 'ok' | 'error' | 'repeated' }[];
};

export type Receipt = {
  runID: string;
  programSha256: string;
  startedAt: number;
  finishedAt: number;
  exitCode: number | null;
  signal: string | null;
  stdout: string;
  stderr: string;
  error?: string;
};

export type WorkflowRound = {
  stage: 'check' | 'trial' | 'assembly' | 'coding' | 'draft' | 'submit' | 'patch' | 'execution';
  result: 'pass' | 'fail' | 'waiting' | 'exhausted';
  /** A check code and an optional 1-based step or test number. No model text or file contents. */
  issue?: string;
  step?: number;
};

/** Why a `cmd /c` line needs the owner's answer (owner decision 2026-12-16). */
export type TerminalShellReason = 'switch' | 'unparsed' | 'group' | 'expansion' | 'escape' | 'redirect' | 'pipe' | 'outside' | 'command' | 'set' | 'shell';

export type RunRecord = {
  id: string;
  state: RunState;
  createdAt: number;
  workspace: string;
  mode: string;
  alias?: string;
  sessionID?: string;
  submissionID?: string;
  generatedProgram?: FileDigest;
  program?: FileDigest;
  receipt?: Receipt;
  artifact?: FileDigest;
  checkedCells?: number;
  finishedAt?: number;
  modelRequestRange?: { after: number; through: number };
  modelCalls?: ModelCall[];
  timing?: TurnTiming;
  /** What the turn's model calls received (sizes and counts only, 2026-12-10). */
  contextManifest?: ContextManifest;
  delegationSummary?: string;
  delegationReply?: string;
  delegationProjectFiles?: string[];
  delegationProjectReviews?: { assistantId: string; ids: string[] };
  /** OEP started this turn to resume a project orchestrator whose delegations settled (2026-12-09). */
  continuation?: true;
  /**
   * A Gateway turn's request to read or write a path outside the bound project with OEP's own file tools, and the owner's
   * answer (owner decision 2026-12-10). One consent card per path and kind.
   */
  pathRequest?: { path: string; access: 'read' | 'write'; decision?: 'allowed' | 'denied' };
  /**
   * The path and kind this turn's owner answer allowed; it holds for the rest of the conversation. `real` is the path's
   * real location when it was allowed: a folder grant covers only that location, even if the folder later becomes a link.
   */
  pathGrant?: { path: string; access: 'read' | 'write'; real?: string };
  /** The path this turn's owner answer refused, so the model is told and continues without it. */
  pathDenied?: { path: string; access: 'read' | 'write' };
  /**
   * A Gateway turn's request to run a `cmd /c` line that goes past the agent terminal's scope, and the owner's answer
   * (owner decision 2026-12-16). One card per turn. `command` is the exact command as shown, `folder` where it runs,
   * `reason` the scope rule it went past and `segment` the part of the line that did. `key` binds the answer to it.
   */
  commandRequest?: { key: string; command: string; folder: string; reason: TerminalShellReason; segment: string;
    decision?: 'allowed' | 'denied' };
  /** The command this turn's owner answer allowed: once, in this turn only. */
  commandGrant?: { key: string };
  /** The command this turn's owner answer refused; it is not asked again in the conversation. */
  commandDenied?: { key: string };
  /** Validated text from the model response interrupted before OpenCode received it. */
  partialReply?: string;
  workflowRounds?: (WorkflowRound & { group: string; at: number })[];
  /** OpenCode never received this turn's message. */
  unsubmitted?: true;
  projectMemory?: {
    identity: string; bindingRevision: number; root: string; delivered?: string;
    evidence: { applied: number; staged: number; commands: number; tests?: number };
    operations?: Record<string, string>[];
    helperOutcome?: 'completed' | 'failed' | 'cancelled';
  };
  projectMemoryUpdate?: { revision: string; changes: { tasks?: number; decisions?: number; handoff?: true; plan?: true; architecture?: true; requirements?: true; skipped?: number; limited?: true } };
  /** Project document settlement ended without an update to display. */
  projectMemorySettled?: true;
  /** The owner took the unsent message back into the composer; the value names the request that did. */
  restored?: string;
  /** Builder drafts this turn wrote before the owner stopped it or it failed; they stay available to continue. */
  partialBuilds?: { build: string; kind: string; name: string; state: string; files: number }[];
  external?: {
    provider: 'codex_cli' | 'claude_code' | 'cursor_agent' | 'gemini_cli' | 'antigravity_cli' | 'copilot_cli'; text: string; digest: string; includesSources: boolean;
    reply?: string; copyDirectory?: string; manifestSha256?: string; files?: { index: number; name: string; deleted: boolean }[];
    modelFallback?: string;
    timings?: HelperTurnTiming;
    /**
     * `created` is the creation time the operating system reports for the process `pid` (an opaque token); it tells the
     * helper from a later process with the same PID. A record without it is never used to signal a process.
     */
    helperJob?: { id?: string; pid?: number; created?: string; projectIdentity?: string };
    helperSession?: { id: string; scope: string };
    /**
     * Earlier conversation put before the helper's prompt (owner decision 2026-12-07): how many messages were handed over,
     * how many earlier ones were left out for size, and whether the helper continued its own session (missed turns only).
     */
    handoff?: { messages: number; omitted: number; resumed: boolean };
    /**
     * A path outside the project that the helper asked to read, and the owner's answer. One consent card per path; an
     * allowed path holds for the rest of the conversation (DECISIONS 2026-12-07).
     */
    // `exposesData`: the path holds OEP's own data folder, which the card says before the owner answers.
    pathRequest?: { path: string; exposesData?: true; decision?: 'allowed' | 'denied' };
    /** A path the helper asked to read that it could already read (the project or an allowed path): no card, a note. */
    readablePath?: string;
    /** The path this turn was allowed to read, granted from an earlier turn's request. */
    grantedPath?: string;
    /** What the helper was not given a full view of: the project index reached its limit or a folder was unreadable. */
    notice?: 'project-index-partial';
    /**
     * The owner asked about Teams, which a helper cannot read (owner decision 2026-12-12): 'gateway' says that Teams needs a
     * Gateway model and where to switch, 'disabled' that 「讀取 Teams」 is off. OEP's own note, shown with the turn.
     */
    teamsHint?: 'gateway' | 'disabled';
    /**
     * How a Claude Code turn got its agent's plugins (phase 4): natively with --plugin-dir, or as text on a Claude Code older
     * than the plugin profile's minimum. A Codex turn (phase 5, `helper: 'codex'`) is native and says how it got the agent
     * templates: as Codex agent roles, or as Skills on an older Codex. `paused` names plugin MCP servers left out of this
     * turn and why.
     */
    plugins?: { mode: 'native' | 'mapped'; helper?: 'codex'; agents?: 'roles' | 'skills';
      paused?: { plugin: string; server: string; reason: 'program-changed' | 'refused' | 'variable' | 'unavailable' | 'secret-missing' }[] };
    /** Helper edits OEP left out instead of failing the turn: the project path is a folder, or a file over 20 MiB. */
    skipped?: { path: string; reason: 'folder' | 'large' }[];
    /**
     * Codex edits in OEP's reserved `.agents` folder of the edit area, which are not kept: how many paths (up to 256) and
     * the first ten.
     */
    reservedEdits?: { count: number; paths: string[] };
    /** `detail` is the helper CLI's own sanitized error text, when the failure carries one. */
    issue?: { code: string; item?: string; detail?: string;
      /** Kept of a failed helper run: its exit code and sanitized output tails (never the assistant's text). */
      diagnostics?: { exit: number | null; stderr?: string; stdout?: string; frames?: string } };
  };
  retries: number;
  errors: string[];
};
