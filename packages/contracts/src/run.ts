export type RunState = 'accepted' | 'running' | 'awaiting_permission' | 'background' | 'failed' | 'indeterminate' | 'verified' | 'cancelled';

export type FileIdentity = { device: string; inode: string; created: string; modified: string; changed: string; bytes: number; sha256: string };
export type FileDigest = { path: string; sha256: string; bytes: number; identity?: FileIdentity };

export type ModelCall = {
  request: number;
  status: number;
  upstreamStatus: number | null;
  elapsedMs: number;
  error?: 'cancelled' | 'timeout' | 'transport' | 'local-gateway-restarting' | 'invalid-completion';
  output?: 'text' | 'tool' | 'empty';
  finishReason?: string;
  tokens?: { prompt: number; completion: number; total: number };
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
  delegationSummary?: string;
  /** Builder drafts this turn wrote before the owner stopped it or it failed; they stay available to continue. */
  partialBuilds?: { build: string; kind: string; name: string; state: string; files: number }[];
  external?: {
    provider: 'codex_cli' | 'claude_code' | 'cursor_agent' | 'gemini_cli'; text: string; digest: string; includesSources: boolean;
    reply?: string; copyDirectory?: string; manifestSha256?: string; files?: { index: number; name: string; deleted: boolean }[];
    issue?: { code: string; item?: string };
  };
  retries: number;
  errors: string[];
};
