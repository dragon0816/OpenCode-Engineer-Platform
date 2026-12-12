// Which chat tool names are OEP's own. Only an exact OEP tool name counts: a custom MCP tool (oep_custom_<id>_<alias>)
// or an external server's tool whose name contains oep_<name> keeps its own name, so it cannot borrow an OEP tool's
// label or show as a Workflow card.

/** The OEP tool key (`file_write` for `oep_file_write`), or '' when the name is not an exact OEP tool name. */
export function ownToolKey(name = '') {
  return name.startsWith('oep_') && !name.startsWith('oep_custom_') ? name.slice(4) : '';
}

/** True for OEP's own Workflow run and preview tools. */
export function workflowToolName(name = '') {
  return name === 'oep_workflow_run' || name === 'oep_workflow_preview';
}

/** The row text for a tool that has no OEP label: its name without the OEP prefixes, with spaces for underscores. */
export function plainToolName(name = '') {
  return name.replace(/^(?:oep|aep)_/, '').replace(/^[\w-]+?_(?:oep|aep)_/, '').replaceAll('_', ' ') || name;
}
