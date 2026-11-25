import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { canonical, sha256 } from '../../../packages/knowledge/src/snapshot.ts';

export const flightQuote = 'SYN-FLIGHT avionics passed the ground trial.';
export const stageQuote = 'The program is in the trial stage.';
export const discardedQuote = 'SYN-HOLD avionics is waiting for confirmation.';
export const promoQuote = 'SYN-PROMO advertises a satellite subscription.';
export const flightSummary = 'Initial flight-system readiness has been demonstrated.';
export const packSource = `<!doctype html><html><head><title>Synthetic flight notes</title></head><body><main><article>
<h1>Synthetic flight notes</h1><p id="flight">${flightQuote}</p>
<p id="trial">${stageQuote}</p><p id="demand">Demand begins within six months.</p>
<section class="sponsored-content"><p>${promoQuote}</p></section>
<p id="hold">${discardedQuote}</p><p id="context">A separate gripper controller appears in the equipment inventory.</p>
</article></main></body></html>`;

export function syntheticDomainPacks(root: string, extraRoboticsCard = false) {
  const write = (path: string, body: string) => {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, body);
  };
  const json = (path: string, body: unknown) => write(path, JSON.stringify(body));
  const repo = 'synthetic-domain-packs';
  json('repo.json', { format: 'aep.knowledge.repo/v1', id: repo, title: 'Synthetic domain packs', type: 'bi' });
  const units: Record<string, unknown> = { schema: 'synthetic/flight@2.0.0' };
  for (const [home, label, type, file, term, question] of [
    ['aerospace', 'Aerospace', 'Trend', 'flight', 'avionics', 'What stage is SYN-FLIGHT in?'],
    ['robotics', 'Robotics', 'Machine', 'robots', 'gripper controller', 'What stage is SYN-MACHINE in?'],
  ]) {
    units['meta:home:' + home] = JSON.stringify({ label, domain: home, keywords: [term],
      description: home === 'aerospace' ? 'Flight control and telemetry' : 'Industrial motion systems' });
    const path = `applications/${home}/skills/${file}-extract/rev-1-fixture.md`;
    units[`skill:${home}/${file}-extract`] = { role: 'extract', path, applies_to: [`applications/${home}/sources`] };
    write(path, `---\nname: ${file}-extract\nrole: extract\ncard_types: ["${type}"]\n---\nSynthetic ${file} extraction instructions.\n`);
    for (const version of ['1.0.0', '2.0.0']) {
      const schema = 'synthetic/' + file;
      json(`schemas/${schema}@${version}.json`, { schema_id: schema, version, domains: [home],
        enum_aliases: { time_to_demand: { 'within six months': '0-6m' } },
        types: [{ name: type, label: home === 'aerospace' ? 'Flight trend' : 'Robot machine', fields: [
          { name: 'stage', label: 'Stage', kind: 'enum', class: 'judgement', required: true, enum: ['trial', 'launch'] },
          { name: 'summary', label: 'Summary', kind: 'str', class: 'judgement' },
          { name: 'scope', label: 'Scope', kind: 'str', class: 'judgement' },
          { name: 'time_to_demand', label: 'Demand', kind: 'enum', class: 'judgement', enum: ['0-6m', '6-18m'] },
        ] }] });
    }
    const card = home === 'aerospace' ? 'flight-baseline' : 'robot-baseline';
    const evidence = home === 'aerospace' ? 'Baseline avionics trial was scheduled.' : 'SYN-MACHINE gripper controller starts a trial.';
    const checkGroup = label + '-checks';
    units[`check:question:${checkGroup}/stage`] = { home, question, must: ['trial'], must_not: ['launch'] };
    const analysis = home + '-stage';
    units['analysis:' + analysis] = { title: label + ' Stage Board', question, kind: 'sql',
      code: "SELECT c.name AS card, json_extract(f.value, '$') AS stage FROM cards c JOIN fields f ON f.card_id=c.id AND f.field='stage' JOIN fields d ON d.card_id=c.id AND d.field='domain' WHERE json_extract(d.value, '$')=:domain",
      chart: { type: 'table' }, params: { domain: { type: 'enum', default: home } } };
    units['meta:dashboard:' + home] = JSON.stringify({ order: [analysis], hidden: [(home === 'aerospace' ? 'robotics' : 'aerospace') + '-stage'] });
    units['card:' + card] = { type, name: card, key: card };
    units[`field:${card}:domain`] = { value: home };
    units[`field:${card}:stage`] = { value: 'trial' };
    units[`evidence:${card}:stage`] = [{ source_name: card + '.md', source_id: card,
      locator: { line_start: 1, line_end: 1 }, excerpt: evidence, basis: 'fact' }];
  }
  if (extraRoboticsCard) {
    units['card:robot-secondary'] = { type: 'Machine', name: 'robot-secondary', key: 'robot-secondary' };
    units['field:robot-secondary:domain'] = { value: 'robotics' };
    units['field:robot-secondary:stage'] = { value: 'launch' };
  }
  const commit = { format: 'aep.knowledge.commit/v1', repo, author: 'fixture', seq: 1, clock: 1,
    kind: 'change', purpose: 'Synthetic domain packs', base: null, created: '2026-01-01T00:00:00Z', files: [],
    ops: Object.entries(units).map(([unit, value]) => ({ unit, value, base: null })) };
  json('commits/fixture/1.json', { ...commit, id: sha256(canonical(commit)) });
  json('work/pending.json', { sets: { 'meta:home:robotics': JSON.stringify({
    label: 'Robotics', domain: 'robotics', keywords: ['gripper controller'], scope: ['robotic handling'],
  }) }, files: {} });
  return root;
}
