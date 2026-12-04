export const securityBlockReason = 'blocked-by-security-software';

const securityErrors = new Set([5, 225, 226, 577, 1260, 0xc0000022, 0xc0000428, 0xc0000906, 0xc0000907]);

export function isWindowsSecurityBlock(code: unknown, output = '') {
  if (code === 'EACCES' || code === 'EPERM') return true;
  if (typeof code === 'number') {
    const status = code >>> 0;
    if (securityErrors.has((status >>> 16) === 0x8007 ? status & 0xffff : status)) return true;
  }
  return /access (?:is )?denied|permission denied|unauthorizedaccess|blocked by (?:group policy|your administrator|.{0,40}(?:security|anti.?virus))|contains a virus|potentially unwanted software|存取遭拒|拒絕存取|防毒軟體.*(?:封鎖|阻擋)/i.test(output);
}
