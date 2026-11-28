export type ReleaseComponent = { name: string; version: string; type: string; license: string; purl: string; source: string;
  sha256?: string; text: string };
type Download = (url: string, sha256: string) => Promise<Uint8Array>;
export function untar(bytes: Uint8Array): { name: string; type: 'file' | 'directory' | 'other'; data: Uint8Array }[];
export function bundleSearxng(files: Record<string, Uint8Array>, pin: unknown, download: Download,
  read: (path: string) => Uint8Array): Promise<ReleaseComponent[]>;
export function bundleRuntimes(files: Record<string, Uint8Array>, pin: unknown, wheels: ReleaseComponent[], download: Download,
  read: (path: string) => Uint8Array): Promise<ReleaseComponent[]>;
