import type { HelpTopic } from '../../apps/adapter/src/help/format.ts';
export function companyHelpZip(publicZip: Uint8Array, companyTopics: HelpTopic[]): { zip: Uint8Array; manifestSha256: string };
