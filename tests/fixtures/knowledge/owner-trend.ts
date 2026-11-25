import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { syntheticDomainPacks } from './domain-packs.ts';

export const trendQuote = 'SYN-TREND optics passed initial trials， with three labs preparing deployments.';
export const trendDateQuote = 'Published ２０２６年１１月２６日.';
export const chartQuote = 'SYN-TREND output count is 42 units.';

export function ownerTrendExport(root: string) {
  syntheticDomainPacks(root);
  const fields = [
    { name: 'name', kind: 'str', class: 'sourced', required: true },
    { name: 'domain', kind: 'list', class: 'sourced', enum: ['aerospace'] },
    { name: 'stage', kind: 'enum', class: 'judgement', enum: ['watch', 'emerging', 'accelerating'] },
    { name: 'time_to_demand', kind: 'enum', class: 'judgement', enum: ['0-6m', '6-18m'] },
    { name: 'our_fit', kind: 'int', class: 'sourced', range: [1, 5] },
    { name: 'confidence', kind: 'enum', class: 'judgement', enum: ['verified', 'assumed'] },
    { name: 'body', kind: 'str', class: 'sourced' },
    { name: 'summary', kind: 'str', class: 'judgement' },
    { name: 'review_due', kind: 'date', class: 'judgement' },
    { name: 'published', kind: 'date', class: 'sourced' },
    { name: 'output_count', kind: 'int', class: 'sourced' },
    { name: 'status', kind: 'enum', class: 'sourced', enum: ['pilot', 'commercial'] },
    { name: 'updated', kind: 'date', class: 'derived' },
  ];
  const schema = { schema_id: 'synthetic/flight', version: '2.0.0', domains: ['aerospace'],
    types: [{ name: 'Trend', label: 'Synthetic optics Trend', fields }], enum_aliases: {
      status: { 'initial trials': 'pilot' }, stage: { 'early adoption': 'emerging' },
    } };
  writeFileSync(join(root, 'schemas/synthetic/flight@2.0.0.json'), JSON.stringify(schema));
  return root;
}
