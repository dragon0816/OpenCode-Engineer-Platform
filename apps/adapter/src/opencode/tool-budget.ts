/**
 * How long the broker waits for a tool's result, from the moment it receives the call, before it answers
 * tool-execution-timeout itself: OpenCode's MCP request deadline (`timeout`, at least 80 s) less up to one second.
 * Work a tool does after this is lost, so long-running tools (sub-agents) finish inside it.
 * A module without imports, so tool services (teams-web.ts) can use it without an import cycle through the broker.
 */
export const brokerToolBudget = (timeout: number) => timeout - Math.min(1_000, Math.floor(timeout / 10));
