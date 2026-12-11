// Types of the host bridge core (app-bridge-host.js), for the contract tests.
export declare const bridgeVersion: string;
export declare const bridgeLimits: Readonly<{ json: number; bytes: number; inFlight: number; subscriptions: number; depth: number }>;
export declare class BridgeError extends Error {
  constructor(code: string, message?: string, detail?: unknown);
  readonly code: string;
  readonly detail?: unknown;
}
export declare function bridgeMajor(version: unknown): number;
export declare function cleanValue(value: unknown, budget?: { json: number; bytes: number }, depth?: number): any;
export declare function plain(value: unknown): any;
export declare function parseRequest(data: unknown): { id: number; method: string; params: Record<string, any> };
export type BridgeContext = { subscribe(key: string, stop: () => void): void; unsubscribe(key: string): void };
export declare function serveBridge(port: MessagePort, options: {
  handlers: Record<string, (params: any, context: BridgeContext) => unknown>;
  forward?: (method: string, params: any) => Promise<unknown>;
  allowed?: (method: string) => boolean;
  onError?: (error: unknown) => void;
}): { emit(event: string, data?: unknown): void; close(): void; readonly closed: boolean; readonly pending: number };
export declare function bridgeMethods(handlers: Record<string, unknown>, runtimeMethods: string[]): string[];
