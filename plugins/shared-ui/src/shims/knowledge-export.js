// Stands in for apps/web/src/knowledge-export.js: the export panel and its download stay in the workbench (nav.open export).
import { call } from '../host.js';

export async function openKnowledgeExport(_openPanel, edition) {
  await call('nav.open', { target: 'export', ...edition }).catch(() => {});
}
