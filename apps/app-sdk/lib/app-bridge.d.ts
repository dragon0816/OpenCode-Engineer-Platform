// Types of @oep/app-bridge 1.0.0 (app-bridge.js). An Application page imports the .js file it bundles under ui/.

/** What OEP tells the page when it connects (host.info). */
export interface HostInfo {
  bridge: string;
  locale: 'zh-TW' | 'en';
  theme: HostTheme;
  application: { id: string; version: string; name: Record<'zh-TW' | 'en', string> };
  page: { id: string; title: Record<'zh-TW' | 'en', string> };
  permissions: Record<string, unknown>;
  /** Host and runtime methods this page may call, for feature detection. */
  methods: string[];
  builder: boolean;
  knowledgeSources: boolean;
  approvedSources: boolean;
}

export interface HostTheme { scheme: 'light' | 'dark'; density: string; tokens: Record<string, string> }

export declare const clientVersion: string;
export declare function bridgeCompatible(hostVersion: string): boolean;

export declare class BridgeError extends Error {
  constructor(code: string, message?: string, detail?: { code: string; params?: Record<string, unknown> });
  readonly code: string;
  readonly detail?: { code: string; params?: Record<string, unknown> };
}

export interface Bridge {
  readonly version: string;
  host: HostInfo | undefined;
  readonly closed: boolean;
  call<T = any>(method: string, params?: Record<string, unknown>, options?: { signal?: AbortSignal; transfer?: Transferable[] }): Promise<T>;
  on<T = any>(event: string, handler: (data: T) => void): () => boolean;
  ready(): Promise<{ ok: true }>;
  close(): void;
}

export declare function cleanResult<T>(value: T): T;
export declare function jsonParams<T>(value: T): T;
export declare function applyTheme(theme: HostTheme | undefined, root?: HTMLElement): void;
export declare function bridgeOverPort(port: MessagePort, options?: { version?: string }): Bridge;
export declare function connect(options?: { timeout?: number; keyboard?: boolean }): Promise<Bridge & { host: HostInfo }>;
export declare function forwardKeyboard(bridge: Bridge, root?: Document): void;
