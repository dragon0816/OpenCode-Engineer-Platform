import type { ReleaseComponent } from './bundled.d.mts';
export function classify(license: string): string;
export function complianceArtifacts(components: ReleaseComponent[]): Record<'sbom.cdx.json' | 'THIRD_PARTY_LICENSES.md' | 'NOTICE', Uint8Array>;
