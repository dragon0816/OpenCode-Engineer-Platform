// Layout adapted from AEP src/capabilities/business_cards/{chart,chart_html}.py.
// Source: dragon0816/agentic-engineering-platform@861d0c0ca0813073f3944d4aff88818980beff2a
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { atRepo } from '../../../launcher/src/paths.ts';
import { cardInputError, type BusinessCards } from './business-card-store.ts';

const escape = (value: string) => value.replace(/[&<>"']/g, char =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);
type Row = { id: string; manager?: string; inferred: boolean; name: string; detail: string; department: string };

function rowsFor(people: ReturnType<BusinessCards['people']>) {
  const rows: Row[] = people.map(person => ({ id: person.id, manager: person.manager,
    name: person.name || person.romanised_name || person.email || '',
    detail: [person.title, person.email, person.status === 'left' ? '已離職 · Left' : ''].filter(Boolean).join(' · '),
    inferred: person.manager_evidence === 'title_inference',
    department: [person.company, person.business_group, person.division, person.department].filter(Boolean).join(' / '),
  })).sort((a, b) => a.department.localeCompare(b.department) || a.name.localeCompare(b.name));
  const ids = new Set(rows.map(row => row.id));
  const ordered: Row[] = [];
  const walk = (row: Row) => {
    ordered.push(row);
    for (const child of rows.filter(item => item.manager === row.id)) walk(child);
  };
  for (const root of rows.filter(row => !row.manager || !ids.has(row.manager))) walk(root);
  return ordered;
}

function html(rows: Row[]) {
  const names = new Map(rows.map(row => [row.id, row.name]));
  const cards = rows.map(row => '<li' + (row.inferred ? ' class="inferred"' : '') + '><strong>' + escape(row.name) + '</strong><p>' + escape(row.detail) +
    '</p><small>' + escape([row.department, row.manager && names.get(row.manager)].filter(Boolean).join(' · ')) + '</small></li>').join('');
  return Buffer.from('<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">' +
    '<title>組織圖 · Organization chart</title><style>body{font:16px system-ui;margin:2rem;color:#142238}ul{padding:0}' +
    'li{list-style:none;border:1px solid #b5c6d8;border-radius:.5rem;margin:.5rem 0;padding:.8rem}p{margin:.25rem 0}' +
    'li.inferred{border-style:dashed}input{font:inherit;padding:.4rem}</style><h1>組織圖 · Organization chart</h1>' +
    '<label>搜尋 · Search <input id="search" type="search"></label><ul>' + cards + '</ul>' +
    '<script>document.querySelector("#search").addEventListener("input",e=>{for(const row of document.querySelectorAll("li"))' +
    'row.hidden=!row.textContent.toLowerCase().includes(e.target.value.toLowerCase())})</script></html>');
}

function png(rows: Row[], signal: AbortSignal) {
  if (process.platform !== 'win32' || !process.env.SystemRoot) throw cardInputError();
  const windows = process.env.SystemRoot;
  const command = join(windows, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return new Promise<Buffer>((resolve, reject) => {
    const child = execFile(command, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'RemoteSigned', '-File', atRepo('scripts/windows/business-card-chart.ps1')],
      { signal, timeout: 12_000, maxBuffer: 3 * 1024 * 1024, windowsHide: true, env: { SystemRoot: windows, WINDIR: windows } },
      (error, data) => {
        if (error) reject(cardInputError());
        else resolve(Buffer.from(data.trim(), 'base64'));
      });
    child.stdin?.on('error', () => {});
    child.stdin?.end(Buffer.from(JSON.stringify(rows)).toString('base64'));
  });
}

export async function businessCardChart(people: ReturnType<BusinessCards['people']>, format: unknown, signal: AbortSignal) {
  if (!['html', 'png', 'both'].includes(String(format))) throw cardInputError();
  const rows = rowsFor(people);
  const files = new Map<string, Buffer>();
  if (format !== 'png') files.set('org-chart.html', html(rows));
  if (format !== 'html') files.set('org-chart.png', await png(rows, signal));
  return files;
}
