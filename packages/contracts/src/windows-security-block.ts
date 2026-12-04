export const securityBlockReason = 'blocked-by-security-software';

const launchSecurityErrors = new Set([5, 225, 226, 577, 1260, 0xc0000022, 0xc0000428, 0xc0000906, 0xc0000907]);

/** A launch code must come from starting the executable, never from its exit status. */
export function isWindowsSecurityBlock(output = '', launchCode?: unknown) {
  if (typeof launchCode === 'number') {
    const status = launchCode >>> 0;
    if (launchSecurityErrors.has((status >>> 16) === 0x8007 ? status & 0xffff : status)) return true;
  }
  return /contains a virus|virus (?:was )?detected|potentially unwanted|blocked by (?:the )?anti.?virus|防毒軟體.*(?:封鎖|阻擋)/i.test(output.replace(/\s+/g, ' '));
}
