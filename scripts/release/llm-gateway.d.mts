import type { ReleaseComponent } from './bundled.d.mts';
type Download = (url: string, sha256: string) => Promise<Uint8Array>;
export const gatewayWheelPrefix: string;
export const gatewayWheelList: string;
export function pypiName(name: string): string;
export function gatewayWheelFiles(pin: unknown, wheels: Uint8Array[], listed?: { purl: string }[]):
  { files: Record<string, Uint8Array>; components: ReleaseComponent[] };
export function bundleLlmGateway(files: Record<string, Uint8Array>, pin: unknown, download: Download,
  listed?: { purl: string }[]): Promise<ReleaseComponent[]>;
