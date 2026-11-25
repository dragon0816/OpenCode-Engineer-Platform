export const mcpHeaderName = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
export const managedMcpHeader = /^(?:host|connection|transfer-encoding|content-length|content-type|accept|accept-encoding|upgrade|te|trailer|expect|proxy-.+|mcp-.+)$/i;

export function secretMcpHeader(name, value) {
  return /authorization|cookie|token|api[-_]?key|(?:^|[-_])key$|secret|password|credential/i.test(name) ||
    /^\s*(?:(?:bearer|basic|digest)\s+|eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.|(?:sk|ghp|github_pat|xox[baprs])[-_][A-Za-z0-9_-]{8})/i.test(value) ||
    /\{env:[A-Za-z_][\w]*\}|\$\{(?:env:)?[A-Za-z_][\w]*\}/.test(value);
}
