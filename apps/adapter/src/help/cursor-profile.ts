import { lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

function hasParentRepository(work: string) {
  for (let folder = dirname(work); folder !== dirname(folder); folder = dirname(folder)) {
    if (lstatSync(join(folder, '.git'), { throwIfNoEntry: false })) return true;
  }
  return false;
}

export function cursorHelpCommands(home: string, enableHelp: string[]) {
  let source: string;
  try { source = readFileSync(join(home, '.cursor', 'mcp.json'), 'utf8'); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [enableHelp];
    throw error;
  }
  // Cursor accepts JSON with comments. Keep quoted values intact while removing comments and trailing commas.
  const json = source.replace(/^\uFEFF/, '').replace(/"(?:\\[\s\S]|[^"\\])*"|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//g,
    match => match.startsWith('"') ? match : ' ').replace(/"(?:\\[\s\S]|[^"\\])*"|,(?=\s*[}\]])/g,
    match => match === ',' ? '' : match);
  const { mcpServers } = JSON.parse(json);
  const deny = Object.keys(mcpServers ?? {}).map(name => {
    if (!/^[\w. -]+$/.test(name)) throw new Error('Unsupported Cursor MCP identifier');
    return ['mcp', 'disable', '--', name];
  });
  return [...deny, enableHelp];
}

/** Supply a project MCP without replacing the owner's Cursor config, home or permission rules. */
export function stageCursorHelp(work: string, config: object) {
  const directory = join(work, '.cursor');
  const git = join(work, '.git');
  const created: string[] = [];
  const close = () => {
    for (const path of created.toReversed()) rmSync(path, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  };
  try {
    mkdirSync(directory);
    created.push(directory);
    writeFileSync(join(directory, 'mcp.json'), JSON.stringify(config), { flag: 'wx', mode: 0o600 });
    // Cursor otherwise walks up to the parent checkout and reads that checkout's MCP file.
    if (hasParentRepository(work)) {
      mkdirSync(git);
      created.push(git);
      mkdirSync(join(git, 'objects'));
      mkdirSync(join(git, 'refs'));
      writeFileSync(join(git, 'HEAD'), 'ref: refs/heads/oep-help\n', { flag: 'wx' });
    }
    return close;
  } catch (error) {
    close();
    throw error;
  }
}
