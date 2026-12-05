// Quotes one argument for the Microsoft C runtime command-line parser.
export function windowsArgument(value: string) {
  let result = '"';
  let slashes = 0;
  for (const character of value) {
    if (character === '\\') { slashes++; continue; }
    result += '\\'.repeat(character === '"' ? slashes * 2 + 1 : slashes) + character;
    slashes = 0;
  }
  return result + '\\'.repeat(slashes * 2) + '"';
}
