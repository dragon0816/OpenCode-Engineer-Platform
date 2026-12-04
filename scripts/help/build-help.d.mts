import type { HelpBundle, HelpTopic } from '../../apps/adapter/src/help/format.ts';
export const publicHelp: string;
export function readHelpTopics(folder: string, edition: HelpTopic['edition']): HelpTopic[];
export function buildHelp(release: string, publicFolder?: string): HelpBundle;
export function mergeHelp(bundle: HelpBundle, companyTopics?: HelpTopic[]): HelpBundle;
