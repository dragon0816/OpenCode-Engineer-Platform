import { PortableError } from '../../../../packages/knowledge/src/portable.ts';
import { identifier, sha256 } from '../../../../packages/knowledge/src/snapshot.ts';
import type { KnowledgeStore } from '../../../../packages/knowledge/src/store.ts';
import type { Domain } from '../../../../packages/knowledge/src/bi/domains.ts';
import { HttpError } from './errors.ts';

export type PortableContext = { domains: (vault: string) => Domain[]; secret: (text: string) => boolean;
  vaultIdentity?: (vault: string) => string | undefined;
  benchmarkScore?: (vault: string, revision: string) => number | undefined;
  /** An edition used only on this OEP (「在這台 OEP 使用」) is not committed to Git or offered to the marketplace. */
  localEdition?: (vault: string, revision: string) => boolean };

export function portableFailure(error: unknown): never {
  if (error instanceof PortableError) {
    switch (error.code) {
      case 'knowledge-import-changed': throw new HttpError(409, 'knowledge-import-changed');
      case 'knowledge-package-sensitive': throw new HttpError(422, 'knowledge-package-sensitive');
    }
  }
  throw new HttpError(422, 'knowledge-package-invalid');
}

export function editionInput(input: Record<string, unknown>) {
  const { vault, revision } = input;
  if (typeof vault !== 'string' || !identifier.test(vault) || typeof revision !== 'string' || !identifier.test(revision)) {
    throw new HttpError(400, 'knowledge-package-invalid');
  }
  return { vault, revision };
}

export function knowledgeExport(knowledge: KnowledgeStore, context: PortableContext, input: Record<string, unknown>, preview: boolean) {
  const { vault, revision } = editionInput(input);
  // confirmConfidential is accepted from older pages and ignored: a confidential edition exports like any other.
  if (Object.keys(input).some(key => !['vault', 'revision', 'confirmConfidential', 'includeOriginals'].includes(key)) ||
      [input.confirmConfidential, input.includeOriginals].some(value => value !== undefined && typeof value !== 'boolean')) {
    throw new HttpError(400, 'knowledge-package-invalid');
  }
  try {
    const domains = context.domains(vault);
    if (preview) {
      const edition = knowledge.portableEdition(vault, revision, domains);
      return { preview: { title: edition.snapshot.vault.title, originalCount: edition.originalHashes.length } } as const;
    }
    const data = knowledge.exportPortable(vault, revision, { domains, benchmarkScore: context.benchmarkScore?.(vault, revision),
      vaultIdentity: context.vaultIdentity?.(vault),
      includeOriginals: input.includeOriginals === true, secret: context.secret });
    return { download: { name: 'knowledge-' + sha256(vault + '\0' + revision).slice(0, 12) + '.oepkb', data, sha256: sha256(data) } } as const;
  } catch (error) { portableFailure(error); }
}
