// Which assistant replies read content from outside the conversation (review 2026-12-11). A terminal card in such a
// reply shows a warning that its command came from a reply that read external content. OEP adds no confirmation: the
// owner's click on 「執行」 stays the consent. External content is web pages, Outlook mail, Teams, attached or read
// files, knowledge and Marketplace content and a helper's reply. The check is conservative: a turn that called any tool
// other than OEP's few tools that read only OEP's own content, had files attached or was answered by a helper counts, and
// so does a reply OEP cannot place in a turn.

/**
 * OEP tools whose results are OEP's own, never outside content. Every other tool counts as reading content. Besides the
 * writers: OEP's bundled help, its redacted diagnostics, the owner's masked secret entry (the value never reaches the
 * reply) and a proposal's state (company test PC, 1.0.60: a Gateway reply that only searched the help got the warning).
 */
const localTools = new Set(['oep_list_specialists', 'oep_file_write', 'oep_workbook_write', 'oep_docs_search', 'oep_doctor_status',
  'oep_request_secret', 'oep_proposal_status']);

function localTool(name) {
  // A custom MCP server's tool (oep_custom_<id>_<name>) is never OEP's own, whatever its name ends with.
  if (String(name ?? '').startsWith('oep_custom_')) return false;
  const base = /(?:^|_)(oep_[a-z_]+)$/.exec(String(name ?? ''))?.[1];
  return localTools.has(base);
}

/** The IDs of the turns that read external content, from the conversation state the page already has. */
export function externalTurns({ runs = [], transcript = [], attachments = [] } = {}) {
  const turns = new Set();
  for (const run of runs) if (run.external) turns.add(run.id);
  for (const item of transcript) {
    if (item.runId && (item.tools ?? []).some(tool => !localTool(tool.name))) turns.add(item.runId);
  }
  // Files the owner attached go with the first message sent after each upload, as the previews do.
  const uploads = attachments.map(file => file.createdAt).filter(Number.isFinite).sort((left, right) => left - right);
  const sent = transcript.filter(item => item.role === 'user' && item.createdAt && !item.unsent)
    .sort((left, right) => left.createdAt - right.createdAt);
  let next = 0;
  for (const item of sent) {
    let attached = false;
    while (next < uploads.length && uploads[next] <= item.createdAt) { next++; attached = true; }
    if (attached && item.runId) turns.add(item.runId);
  }
  return turns;
}

/** Whether a reply's terminal cards show the external content warning. Unknown turns do. */
export function fromExternalContent(item, turns) {
  return !item?.runId || turns.has(item.runId);
}
