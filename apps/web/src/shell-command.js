const languages = new Map([
  ['powershell', 'powershell'], ['pwsh', 'powershell'], ['ps1', 'powershell'],
  ['bash', 'git-bash'], ['sh', 'git-bash'], ['cmd', 'cmd'], ['bat', 'cmd'],
  ['shell', 'powershell'], ['console', 'powershell'],
]);

const invisible = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]|\p{Cf}|\p{Default_Ignorable_Code_Point}/u;
const encoder = new TextEncoder();

export function commandShell(language) {
  return languages.get(language.toLowerCase());
}

export function commandIssue(text) {
  if (!text.isWellFormed() || invisible.test(text)) return 'invisible';
  if (encoder.encode(text).byteLength > 8192) return 'too-large';
}

export function supportsCommandPaste(shell, text) {
  if (shell === 'cmd') return !/[\r\n\t]/.test(text);
  return shell !== 'git-bash' || !text.includes('\r');
}
