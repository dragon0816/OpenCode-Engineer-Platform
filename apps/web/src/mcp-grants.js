import { message, setText, textNode } from './i18n.js';
import { projectLabel } from './api.js';

/**
 * Which assistants (and their workspaces) may use one MCP server: the checkboxes of 能力 → MCP, also used by the cards of
 * 能力 → 連接器. `onChange(workspaceId, enabled, checkbox)` saves one choice; the checkbox shows the saved state until then.
 * Returns undefined when no workspace can use the server. Each page passes its own `idPrefix`: both pages stay in the
 * document, so the checkbox ids must not collide.
 */
export function mcpGrantList({ server, workspaces, projects, open = false, summary = message('capabilities.mcp-grants'), idPrefix = 'mcp-grant',
  onChange }) {
  const grants = document.createElement('details');
  grants.dataset.server = server.id;
  grants.open = open;
  const heading = document.createElement('summary');
  setText(heading, summary);
  grants.append(heading);
  for (const workspace of workspaces) {
    const project = workspace.layout === 'legacy_secondary' ? 'secondary' : 'default';
    if (!server.appliesToProjects.includes(project)) continue;
    const grant = document.createElement('input');
    grant.type = 'checkbox';
    grant.id = `${idPrefix}-${server.id}-${workspace.id}`;
    grant.checked = workspace.servers.includes(server.id);
    const label = document.createElement('label');
    label.className = 'capability-consent';
    const name = workspace.name ?? projectLabel(projects.find(({ id }) => id === project) ?? { id: project });
    const assistant = document.createElement('span');
    setText(assistant, workspace.assistantName || message('ui.assistant'));
    if (workspace.assistantName) assistant.dataset.uiContent = '';
    const text = document.createElement('span');
    text.append(assistant, ' · ', textNode(name));
    label.append(grant, text);
    grants.append(label);
    grant.addEventListener('change', () => {
      grant.checked = !grant.checked;
      onChange(workspace.id, !grant.checked, grant);
    });
  }
  return grants.childElementCount > 1 ? grants : undefined;
}
