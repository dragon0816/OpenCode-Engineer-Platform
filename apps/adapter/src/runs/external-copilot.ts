import { randomUUID } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ensureCopyDirectory } from './external-copy.ts';
import { checkDirectory, scopedPath } from './workspace.ts';

/**
 * GitHub Copilot CLI as an OEP external helper (docs/design/PROPOSAL_COPILOT_HELPER.md). OEP runs the official CLI with
 * an OEP-owned Copilot home under its data folder, the same way it gives Antigravity its own profile: the owner's
 * ~/.copilot (settings, hooks, skills, agents, plugins, MCP servers, custom instructions, trusted folders) is never read
 * or changed. Copilot keeps its sign-in token in Windows Credential Manager (or, when that is unavailable, in its own
 * config file inside this home); OEP never reads the token.
 */

/** The version OEP installs. The CLI updates itself by default; OEP turns that off so this version stays the one that runs. */
export const copilotPinnedVersion = '1.0.119';
export const copilotPackage = '@github/copilot@' + copilotPinnedVersion;

const profileName = 'copilot-profile';
const generationFile = 'copilot-profile-id';
const profileId = '[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}';
const profileIdPattern = new RegExp('^' + profileId + '$');
const profileNamePattern = new RegExp('^' + profileName + '(?:-' + profileId + ')?$');


function plainFile(path: string) {
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (info && (!info.isFile() || info.isSymbolicLink())) throw new Error('Invalid Copilot profile file');
  return info;
}

function profileGeneration(root: string) {
  const path = scopedPath(root, generationFile);
  const info = plainFile(path);
  if (!info) return '';
  if (info.size !== 37) throw new Error('Invalid Copilot profile ID');
  const id = readFileSync(path, 'utf8').trim();
  if (!profileIdPattern.test(id)) throw new Error('Invalid Copilot profile ID');
  return '-' + id;
}

function replaceText(path: string, contents: string) {
  plainFile(path);
  const pending = path + '-' + randomUUID() + '.tmp';
  writeFileSync(pending, contents, { flag: 'wx' });
  try { renameSync(pending, path); } finally { rmSync(pending, { force: true }); }
}

/**
 * The settings of the OEP Copilot home. Copilot looks for Skills in `.github/skills`, `.agents/skills` and
 * `.claude/skills` of the working folder and of every parent up to a repository root (`copilot help skills`). OEP's
 * working copies sit in the data folder under the user's profile, with no repository root above them, so the search
 * would reach the user's own folders and put the names and descriptions of their Skills into the turn.
 * `ignoredSkillsLocations` takes folders whose Skills Copilot skips, the folders below them included (checked with the
 * pinned 1.0.119 and synthetic Skills: `copilot skill list` then shows only Copilot's built-in Skills). Every drive root
 * is listed, so no Skill folder on disk is read.
 */
export const copilotSettings = JSON.stringify({
  ignoredSkillsLocations: [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].map(letter => letter + ':\\'),
}, null, 2) + '\n';

/**
 * The OEP Copilot profile of this data folder: its Copilot home (with OEP's settings), cache, an empty GitHub CLI
 * folder (so Copilot does not fall back to the owner's `gh` sign-in) and the variables that keep a run to OEP's controls.
 */
export function copilotProfile(root: string, operation: 'probe' | 'login' | 'run' = 'run') {
  const profile = ensureCopyDirectory(root, profileName + profileGeneration(root));
  const home = ensureCopyDirectory(profile, 'home').root;
  const settings = join(home, 'settings.json');
  if (!plainFile(settings) || readFileSync(settings, 'utf8') !== copilotSettings) replaceText(settings, copilotSettings);
  const environment: Record<string, string> = {
    COPILOT_HOME: home,
    COPILOT_CACHE_HOME: ensureCopyDirectory(profile, 'cache').root,
    GH_CONFIG_DIR: ensureCopyDirectory(profile, 'gh').root,
    // Keep the installed (pinned) version: no download, and no newer cached version run in its place.
    COPILOT_AUTO_UPDATE: 'false',
    // Copilot starts no child process of its own: no shell command, hook, Git, MCP server, language server or indexer.
    // Sign-in is Copilot's own `copilot login`, which may open the browser, as in the owner's terminal.
    ...(operation !== 'login' && { COPILOT_ALLOW_PROCESS_SPAWN: '0' }),
    // Only plugins passed with --plugin-dir load (OEP passes none).
    COPILOT_PLUGIN_DIR_ONLY: 'true',
    USE_TGREP: 'false',
    NO_COLOR: '1',
  };
  return { root: profile.root, home, environment };
}

/** Starts a new, empty profile: the sign-in OEP recorded is gone, so Copilot is signed out in OEP. */
export function resetCopilotProfile(root: string) {
  checkDirectory(root);
  replaceText(scopedPath(root, generationFile), randomUUID() + '\n');
  return cleanRetiredCopilotProfiles(root);
}

/** Removes the profiles a reset retired. Returns true when one could not be removed yet (a file was in use). */
export function cleanRetiredCopilotProfiles(root: string) {
  let retired: string[];
  try {
    const directory = lstatSync(root, { throwIfNoEntry: false });
    if (!directory) return false;
    if (!directory.isDirectory() || directory.isSymbolicLink()) return true;
    const active = profileName + profileGeneration(root);
    retired = readdirSync(root).filter(name => name !== active && profileNamePattern.test(name));
  } catch { return true; }
  let pending = false;
  for (const name of retired) {
    try {
      const path = scopedPath(root, name);
      checkDirectory(path);
      rmSync(path, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    } catch { pending = true; }
  }
  return pending;
}

const githubLogin = (value: unknown) => typeof value === 'string' && /^[a-z\d](?:[a-z\d]|-(?=[a-z\d])){0,38}(?:_[a-z\d]{1,30})?$/i.test(value) ? value : undefined;
const record = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

/**
 * Whether the OEP Copilot profile records a signed-in GitHub account, and which. Copilot CLI has no status command, and
 * running it without a prompt would start a session; so OEP reads the account record Copilot keeps in `config.json` of
 * this profile (a JSON file with `//` comment lines), like Gemini CLI's status. The token itself stays in Credential
 * Manager and is never read. A token GitHub has revoked still shows as signed in until a turn reports it.
 */
export function copilotSignIn(home: string): { login: 'signedIn' | 'signedOut' | 'probeFailed'; account?: string } {
  let text: string;
  try {
    if (!plainFile(join(home, 'config.json'))) return { login: 'signedOut' };
    text = readFileSync(join(home, 'config.json'), 'utf8');
  } catch { return { login: 'probeFailed' }; }
  let config: Record<string, unknown> | undefined;
  try { config = record(JSON.parse(text.split(/\r?\n/).filter(line => !/^\s*\/\//.test(line)).join('\n') || '{}')); }
  catch { return { login: 'probeFailed' }; }
  if (!config) return { login: 'probeFailed' };
  const last = record(config.last_logged_in_user ?? config.lastLoggedInUser);
  const users = config.logged_in_users ?? config.loggedInUsers;
  const listed = Array.isArray(users) ? users.map(record).filter(Boolean) as Record<string, unknown>[] : [];
  const user = last ?? listed[0];
  if (!user) return { login: 'signedOut' };
  const account = githubLogin(user.login);
  return { login: 'signedIn', ...(account && { account }) };
}
