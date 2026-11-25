// Adapted from dragon0816/agentic-engineering-platform aep_bi/cards/{packs,analyses,pack_default}.py @ 861d0c0ca0813073f3944d4aff88818980beff2a, used with the rights holder's permission
import { cardDomains } from '../../../../packages/knowledge/src/bi/domains.ts';
import type { Snapshot } from '../../../../packages/knowledge/src/snapshot.ts';
import type { Analysis } from './domain-packs.ts';
import type { documentWorker } from './document-worker.ts';

export function domainSnapshot(snapshot: Snapshot, domain: string) {
  if (!domain) return snapshot;
  const cards = snapshot.cards.filter(card => cardDomains(card, snapshot.schema.document.domain).some(item => item.id === domain));
  const ids = new Set(cards.map(({ id }) => id));
  const passages = snapshot.passages.filter(({ cardId }) => cardId && ids.has(cardId));
  const sources = new Set(passages.map(({ sourceId }) => sourceId));
  return { ...snapshot, cards, passages, sources: snapshot.sources.filter(({ id }) => sources.has(id)),
    relationships: snapshot.relationships.filter(({ from, to }) => ids.has(from) && ids.has(to)) };
}

function builtin(analysis: Analysis, snapshot: Snapshot) {
  const cards = snapshot.cards.filter(card => !card.title.startsWith('SAMPLE-'));
  if (analysis.builtin === 'recent-signals') {
    const rows = cards.filter(card => card.type === 'Signal').map(({ key, fields }) =>
      [String(fields.date ?? ''), String(fields.title ?? key), String(fields.summary ?? ''),
        String(fields.so_what ?? ''), String(fields.reliability ?? '')])
      .sort((left, right) => right[0].localeCompare(left[0])).slice(0, 10);
    return { columns: ['date', 'signal', 'summary', 'impact', 'reliability'], rows };
  }
  if (analysis.builtin === 'funnel') {
    const opportunities = cards.filter(card => card.type === 'Opportunity');
    const rows = ['lead', 'qualified', 'proposal', 'eval', 'negotiation', 'won', 'lost'].map(stage => {
      const names = opportunities.filter(({ fields }) => fields.deal_stage === stage).map(({ title }) => title).sort();
      return [stage, names.length, names.join(', ')];
    });
    return { columns: ['stage', 'count', 'opportunities'], rows };
  }
  if (analysis.builtin === 'trend-priority') {
    const priority = (value: unknown) => Number.isFinite(Number(value)) ? Number(value) : 0;
    const rows = cards.filter(({ type, fields }) => type === 'Trend' && fields.stage !== 'fading')
      .map(({ title, fields }) => ({ title, stage: String(fields.stage ?? ''), demand: String(fields.time_to_demand ?? ''),
        impact: priority(fields.measurement_impact), fit: priority(fields.our_fit) }))
      .map(row => ({ ...row, priority: row.impact * row.fit }))
      .sort((a, b) => b.priority - a.priority).slice(0, 25)
      .map(({ title, stage, demand, impact, fit, priority }) => [title, stage, demand, impact, fit, priority]);
    return { columns: ['trend', 'stage', 'time to demand', 'measurement impact', 'fit', 'priority'], rows };
  }
  const counts = new Map<string, number>();
  const covered = new Set(snapshot.passages.map(({ cardId }) => cardId));
  for (const card of cards) {
    if (covered.has(card.id)) counts.set(card.type, (counts.get(card.type) ?? 0) + 1);
  }
  return { columns: ['type', 'count'], rows: [...counts].sort(([a], [b]) => a.localeCompare(b)) };
}

export async function analysisResults(analyses: Analysis[], snapshot: Snapshot | undefined, domain: string,
  worker: typeof documentWorker, signal: AbortSignal) {
  const metadata = ({ id, title, question, chart, kind, code, builtin }: Analysis) => ({ id, title, question, chart,
    ...(kind === 'builtin' && !code && { builtin }) });
  const builtins = new Map(analyses.filter(item => item.kind === 'builtin').map((item) => [
    item.id, { ...metadata(item), ...(snapshot && builtin(item, domainSnapshot(snapshot, domain))) },
  ]));
  const sql = analyses.filter(item => item.kind === 'sql').slice(0, 24);
  const results: Record<string, { columns?: string[]; rows?: (string | number | null)[][] }> = {};
  for (const authored of [false, true]) {
    const selected = sql.filter(item => Boolean(item.authored) === authored);
    if (!selected.length) continue;
    const cards = snapshot && authored ? domainSnapshot(snapshot, domain).cards : snapshot?.cards ?? [];
    const cardRows = cards.map(({ id, key, title, type, version, fields, domainAssignment }) => [id, type, key, title, version,
      domainAssignment ? { ...fields, domain: domainAssignment.id } : fields]);
    const input = Buffer.from(JSON.stringify({ cards: cardRows, domain, queries: selected.map(({ id, code, params }) => ({ id, code, params })) }));
    if (input.length <= 8 * 1024 * 1024) {
      try { Object.assign(results, await worker(['dashboard'], input, AbortSignal.any([signal, AbortSignal.timeout(15_000)]))); }
      catch { signal.throwIfAborted(); }
    }
  }
  return analyses.map(item => builtins.get(item.id) ?? { ...metadata(item), ...results[item.id] });
}
