// Installed Workflows an assistant's form shows checked (owner decision 2026-12-11): an assistant on the LLM Gateway has
// every installed Workflow by default; one on an external CLI (Claude Code, Codex, Cursor…) has only explicit grants.

/** The Workflows a new assistant on this model source starts with. */
export function defaultWorkflowGrants(source, workflows) {
  return source === 'gateway' ? workflows.map(({ id }) => id).sort() : [];
}

/**
 * A new assistant's Workflow choice when its model source is known or changed. The default for the new source replaces the
 * choice only while the owner has not changed the default applied for the previous source.
 */
export function followWorkflowDefault(chosen, applied, source, workflows) {
  const untouched = applied === undefined ||
    JSON.stringify([...chosen].sort()) === JSON.stringify(defaultWorkflowGrants(applied, workflows));
  return untouched ? { workflows: defaultWorkflowGrants(source, workflows), applied: source } : { workflows: chosen, applied };
}

/**
 * The Workflow fields a save sends. A model source change also sends the Workflows shown, because what a Gateway assistant
 * has without a saved choice differs from what an external one has. `workflowsShown` lets the server turn off only the
 * Workflows the owner saw and left unchecked.
 */
export function workflowSaveFields(settings, chosen, workflows) {
  if (settings.workflows === undefined && settings.modelSource === undefined) return {};
  return { workflows: chosen, workflowsShown: workflows.map(({ id }) => id) };
}
