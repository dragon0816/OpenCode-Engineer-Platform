export const credentialPlaceholder: string;
export const missingCredential: string;
export const executableFolder: (path: string) => string;

type Header = { name: string; value: string };
type Secret = Header & { placeholder?: string; configured?: boolean };
type OAuth = { client: 'dynamic' | 'static'; id: string; idPlaceholder?: string; secret: string;
  secretPlaceholder?: string; configured?: boolean; scopes: string };
type Timeouts = { startup: number; catalog: number; execution: number };
type Common = { name: string; enabled: boolean; localService: boolean; appliesToProjects: string[];
  dataScope: string; timeouts: Partial<Timeouts>; credentials: Secret[] };
type Definition = Common & ({ transport: 'stdio'; command: string[]; cwd: string } |
  { transport: 'remote'; url: string; plainHeaders: Header[]; oauth?: OAuth });
type Issue = { code: string; line: number };

export function serverSnippet(text: string, options?: { secretNames?: string[]; discardSecrets?: boolean;
  defaults?: Partial<Omit<Common, 'credentials'>> }): { definition: Definition; warnings: Issue[];
  lineFor: (...keys: string[]) => number; error?: never } | { error: Issue; warnings?: Issue[] };
export function formatMcpConfig(definition: Definition & { timeouts: Timeouts }): string;
export function splitMcpImport(text: string): string[];
