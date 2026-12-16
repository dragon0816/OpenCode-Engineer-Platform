import assert from 'node:assert/strict';
import { test } from 'node:test';
import { credentialMarker, delegationReplyLimit, delegationSummaryText, keptDelegationReply, pathMarker, redactLocalPaths, setUsablePathRoots, urlMarker, usablePathRoots } from '../../apps/adapter/src/runs/local-path-redaction.ts';

const same = (text: string) => assert.equal(redactLocalPaths(text), text, text);
const summary = (text: string) => delegationSummaryText(text, value => value);

test('arithmetic, division and operators are never taken for a path', () => {
  // The field case: a Fahrenheit conversion lost everything after the slash.
  same('return (f - 32.0) / 5.0 + 32.0');
  same('celsius = (fahrenheit - 32) * 5 / 9');
  same('ratio = a / b');
  same('x = 1 / 2 / 3');
  same('rate: 3 req / s, about 12 MB / min');
  same('The result is total / count, rounded.');
  same('結果是 total / 5.0 + 32.0。');
  same('a // b floors, a /= 2 halves, a ~/ b is integer division in Dart');
  same('if (a / b > 1 && c / d < 2) { return a / (b + c); }');
  same('const re = /^\\d+\\/\\d+$/; text.replace(/ +/g, " ")');
  same('1/2 + 3/4 = 5/4');
});

test('relative paths, routes, Unix system paths and other Unix-like fragments stay', () => {
  same('Edit src/main.py and tests/test_main.py, then run ./run.sh');
  same('GET /api/v1/items/42 returns 200; POST /users/7/profile returns 201');
  same('#!/usr/bin/env python3');
  same('See /etc/hosts and /tmp/build.log, or /var/log/app');
  same('The route /home/dashboard opens the overview');
  same('sed -e s/foo/bar/g file.txt');
  same('and/or, yes/no, 2026/12/04, km/h, TCP/IP, n/a');
  same('import a from "../lib/a.js"; import b from "./b/index.js"');
  same('git diff HEAD~1 -- docs/ && ls -la ../');
  same('C: is the system drive and D: holds data');
  same('Use key:value pairs such as a:/ or b:\\');
});

test('URLs that are not local are not paths', () => {
  same('Docs: https://example.com/home/user/guide and http://example.org/Users/list/all?page=2');
  same('pip install git+https://example.com/org/repo.git@v1.2.3#egg=pkg');
  assert.equal(summary('Read https://example.com/api/v1/items?x=1 for details'), 'Read https://example.com/api/v1/items?x=1 for details');
});

test('drive-letter paths are masked, and only the path', () => {
  assert.equal(redactLocalPaths('Saved to C:\\Users\\tester\\project\\calc.py, then ran it.'), `Saved to ${pathMarker}, then ran it.`);
  assert.equal(redactLocalPaths('open C:/Users/tester/project/calc.py now'), `open ${pathMarker} now`);
  assert.equal(redactLocalPaths('Installed in C:\\Program Files\\Synthetic App\\bin\\tool.exe and started'), `Installed in ${pathMarker} and started`);
  assert.equal(redactLocalPaths('d:\\work\\a.txt and E:\\b\\c.txt'), `${pathMarker} and ${pathMarker}`);
  assert.equal(redactLocalPaths('(see C:\\work\\notes.md).'), `(see ${pathMarker}).`);
  assert.equal(redactLocalPaths('檔案在 C:\\Users\\tester\\calc.py。請執行 total / 2。'), `檔案在 ${pathMarker}。請執行 total / 2。`);
  // The separator after the drive is the path's separator: what follows on the line is still arithmetic.
  assert.equal(redactLocalPaths('python C:\\work\\calc.py 3 / 4'), `python ${pathMarker} 3 / 4`);
  assert.equal(redactLocalPaths('run C:\\work\\calc.py and print 3/4'), `run ${pathMarker} and print 3/4`);
  assert.equal(redactLocalPaths('\\\\?\\C:\\Users\\tester\\long\\name.txt'), `\\\\?\\${pathMarker}`);
});

test('UNC paths are masked', () => {
  assert.equal(redactLocalPaths('Copy from \\\\fileserver\\share\\team\\report.xlsx today'), `Copy from ${pathMarker} today`);
  assert.equal(redactLocalPaths('\\\\fs01.example.test\\public'), pathMarker);
  assert.equal(redactLocalPaths('share = "\\\\\\\\fileserver\\\\share\\\\data.csv"', true), `share = "${pathMarker}"`);
  // Escaped backslashes in a string are not a server and a share.
  same('pattern = "\\\\d+\\\\.\\\\d+"');
  same('print("\\\\alpha\\\\beta")');
  same('re.compile("\\\\w\\\\s")');
  same('a line break is written \\\\ in LaTeX');
});

test('user profile paths written the Unix way and home-relative paths are masked', () => {
  assert.equal(redactLocalPaths('cd /c/Users/tester/project && ls'), `cd ${pathMarker} && ls`);
  assert.equal(redactLocalPaths('cat /mnt/c/Users/tester/notes.txt'), `cat ${pathMarker}`);
  assert.equal(redactLocalPaths('It is in /Users/tester/Documents/plan.md.'), `It is in ${pathMarker}.`);
  assert.equal(redactLocalPaths('It is in /home/tester/project/plan.md'), `It is in ${pathMarker}`);
  assert.equal(redactLocalPaths('The settings are in ~/.config/tool/settings.json'), `The settings are in ${pathMarker}`);
});

test('code keeps everything except an absolute local path', () => {
  const code = [
    'Here is the program:',
    '',
    '```python',
    'def to_celsius(f):',
    '    return (f - 32.0) / 5.0 * 9.0  # not a path',
    '',
    'def mean(values):',
    '    return sum(values) / len(values)',
    '',
    'half = total ~/ 2',
    'with open("data/input.csv") as source, open(r"C:\\Users\\tester\\out\\result.csv", "w") as target:',
    '    target.write(source.read())',
    'home = "~/notes"',
    '```',
    '',
    'Run it with `python calc.py 10 / 4` or from `C:\\Users\\tester\\project`.',
  ].join('\n');
  const expected = code
    .replace('C:\\Users\\tester\\out\\result.csv', pathMarker)
    .replace('C:\\Users\\tester\\project', pathMarker);
  assert.equal(redactLocalPaths(code), expected);
  // Home-relative is masked in prose only.
  assert.equal(redactLocalPaths('`cd ~/work` moves to ~/work'), `\`cd ~/work\` moves to ${pathMarker}`);
  // A fenced block that was cut off is still code to its end.
  assert.equal(redactLocalPaths('```js\nconst half = n ~/ 2; const p = "~/x/y";'), '```js\nconst half = n ~/ 2; const p = "~/x/y";');
});

test('a delegation summary keeps code, public URLs and arithmetic, and masks credentials as values', () => {
  const answer = [
    'I wrote the converter. Source: https://example.com/docs/formula',
    '',
    '```python',
    'def f_to_c(f):',
    '    return (f - 32.0) / 1.8',
    '',
    'def c_to_f(c):',
    '    return c * 9.0 / 5.0 + 32.0',
    '',
    'token = tokens[i]',
    'password = input("Password: ")',
    'node = {"token": "NUMBER", "value": 5.0}',
    'API_KEY = "abcd1234efgh5678"',
    'total = count1-count2',
    '```',
    '',
    '- token: the lexer emits one token per number',
    '- password: Passw0rd1234 was used in the test',
    '- preview at http://127.0.0.1:8123/pair?code=1234 and file:///C:/Users/tester/a.html',
    '- saved as C:\\Users\\tester\\project\\convert.py',
    '- header Authorization: Bearer abcdefghijklmnop',
  ].join('\n');
  const text = summary(answer);
  for (const kept of ['https://example.com/docs/formula', 'return (f - 32.0) / 1.8', 'return c * 9.0 / 5.0 + 32.0',
    'token = tokens[i]', 'password = input("Password: ")', 'node = {"token": "NUMBER", "value": 5.0}', 'total = count1-count2',
    '- token: the lexer emits one token per number']) assert.ok(text.includes(kept), kept);
  assert.ok(text.includes(`API_KEY = "${credentialMarker}"`));
  assert.ok(text.includes(`- password: ${credentialMarker} was used in the test`));
  assert.ok(text.includes(`- preview at ${urlMarker} and ${urlMarker}`));
  assert.ok(text.includes(`- saved as ${pathMarker}`));
  for (const gone of ['abcd1234efgh5678', 'Passw0rd1234', '127.0.0.1', 'tester', 'abcdefghijklmnop']) assert.ok(!text.includes(gone), gone);
});

test('the secrets OEP knows are removed first', () => {
  assert.equal(delegationSummaryText('key synthetic-secret-value is set; x = a / b', text => text.replaceAll('synthetic-secret-value', '[redacted]')),
    'key [redacted] is set; x = a / b');
});

// Review of 9a90d4f: each of these reached the orchestrator, or a tool card, unmasked.
test('a signed or credentialed URL keeps its address and loses its credentials', () => {
  assert.equal(summary('Download https://files.example.test/report.pdf?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIASYNTHETIC&X-Amz-Signature=0123abcd&part=2 now'),
    'Download https://files.example.test/report.pdf?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=REDACTED&X-Amz-Signature=REDACTED&part=2 now');
  // Written in parts: the repository's own scan refuses a URL with credentials in a source file.
  const userinfo = (user: string, host: string) => 'https://' + user + ':' + 'synthetic-pass' + '@' + host;
  assert.equal(summary('Clone ' + userinfo('synthetic-user', 'git.example.test/org/repo.git.')), 'Clone https://git.example.test/org/repo.git.');
  assert.equal(summary('`curl ' + userinfo('user', 'api.example.test/v1/items?limit=5') + '`'), '`curl https://api.example.test/v1/items?limit=5`');
  assert.equal(summary('Callback https://app.example.test/done#access_token=synthetic123&state=x'), 'Callback https://app.example.test/done');
  assert.equal(summary('wss://stream.example.test/feed?token=synthetic123&topic=a'), 'wss://stream.example.test/feed?token=REDACTED&topic=a');
  // A URL without credentials is not rewritten, whatever it holds.
  for (const url of ['https://example.com/api/v1/items?x=1&page=2#section', 'git+https://example.com/org/repo.git@v1.2.3#egg=pkg',
    'See [the guide](https://example.com/a/b_(c)).', 'https://example.com/search?q=a+b%20c&sort=desc']) assert.equal(summary(url), url);
});

test('an Authorization value is masked after its scheme, in prose and in code', () => {
  assert.equal(summary('The request sent Authorization: Basic c3ludGhldGljOnBhc3M= and failed.'),
    `The request sent Authorization: Basic ${credentialMarker} and failed.`);
  const code = ['```sh', 'curl -H "Authorization: Basic c3ludGhldGljOnBhc3M=" https://api.example.test/v1', "headers = {'Authorization': 'Digest c3ludGhldGljZGlnZXN0'}",
    'fetch(url, { headers: { authorization: "Token synthetic1234" } })', '```'].join('\n');
  const masked = summary(code);
  assert.doesNotMatch(masked, /c3ludGhldGlj|synthetic1234/);
  assert.ok(masked.includes(`curl -H "Authorization: Basic ${credentialMarker}" https://api.example.test/v1`));
  assert.ok(masked.includes(`headers = {'Authorization': 'Digest ${credentialMarker}'}`));
  // The word in a sentence is not a header.
  const prose = 'Authorization: the process of granting access. Basic authentication is one scheme.';
  assert.equal(summary(prose), prose);
});

test('an API key header and a .env setting are masked inside code', () => {
  const code = ['```', "curl -H 'X-API-Key: synthetickey0001' https://api.example.test/v1", 'x-api-key: synthetickey0002',
    'API_KEY=synthetickey0003', 'export MY_SERVICE_SECRET_KEY=syntheticsecret', 'DB_PASSWORD=synthetic-pass!', 'GITHUB_TOKEN="synthetictoken4"',
    '# These are not credentials and stay:', 'MAX_TOKENS=4096', 'TOKEN_LIMIT=100000', 'GITHUB_TOKEN=$OTHER_TOKEN', 'API_KEY=os.getenv("API_KEY")',
    'PASSWORD_MIN_LENGTH=12', 'token = tokens[i]', 'password = hashed1.digest()', 'next_token = lexer1.next()', 'total = count1-count2', '```'].join('\n');
  const masked = summary(code);
  assert.doesNotMatch(masked, /synthetickey000|syntheticsecret|synthetic-pass|synthetictoken4/);
  for (const kept of ["curl -H 'X-API-Key: " + credentialMarker + "' https://api.example.test/v1", 'API_KEY=' + credentialMarker,
    'export MY_SERVICE_SECRET_KEY=' + credentialMarker, 'GITHUB_TOKEN="' + credentialMarker + '"', 'MAX_TOKENS=4096', 'TOKEN_LIMIT=100000',
    'GITHUB_TOKEN=$OTHER_TOKEN', 'API_KEY=os.getenv("API_KEY")', 'PASSWORD_MIN_LENGTH=12', 'token = tokens[i]', 'password = hashed1.digest()',
    'next_token = lexer1.next()', 'total = count1-count2']) assert.ok(masked.includes(kept), kept);
});

test('a GitHub fine-grained token is masked like a classic one', () => {
  // Copilot CLI signs in with fine-grained tokens; one printed in an error must not stay in a run record.
  const token = 'github_pat_' + 'A1b2'.repeat(12);
  assert.equal(summary(`Error: token ${token} could not be validated`), `Error: token ${credentialMarker} could not be validated`);
  assert.equal(summary(`Signed in with ${token}.`), `Signed in with ${credentialMarker}.`);
});

test('JSON credentials are masked by their key, and a parser’s JSON is not', () => {
  const json = '{"client_id": "synthetic-app", "client_secret": "GOCSPX-syntheticsecret", "refresh_token": "1//synthetic-refresh", "api-key": "syntheticapikey", "password": "synthetic pass"}';
  assert.equal(summary(json), `{"client_id": "synthetic-app", "client_secret": "${credentialMarker}", "refresh_token": "${credentialMarker}", "api-key": "${credentialMarker}", "password": "${credentialMarker}"}`);
  assert.equal(summary("config = {'access_token': 'syntheticaccess', 'private_key': 'syntheticprivate'}"),
    `config = {'access_token': '${credentialMarker}', 'private_key': '${credentialMarker}'}`);
  for (const kept of ['{"token": "NUMBER", "value": 5.0}', '{"token": "IDENTIFIER", "secret": "confidential"}', '{"primary_key": "customer_id_1", "sort_key": "created_at2"}',
    'tokens = [{"type": "token", "text": "x1234567"}]']) assert.equal(summary(kept), kept);
});

test('long-form UNC paths, names with spaces, Unix homes and JSON-escaped paths are masked', () => {
  assert.equal(redactLocalPaths('Open \\\\?\\UNC\\fileserver\\share\\team\\plan.docx today'), `Open ${pathMarker} today`);
  assert.equal(redactLocalPaths('p = "\\\\\\\\?\\\\UNC\\\\fileserver\\\\share\\\\plan.docx"', true), `p = "${pathMarker}"`);
  // A share or a last folder of several capitalized words belongs to the path; the sentence after it does not.
  assert.equal(redactLocalPaths('It is on \\\\fileserver\\Team Share\\Annual Reports and can be read.'), `It is on ${pathMarker} and can be read.`);
  assert.equal(redactLocalPaths('It is on \\\\fileserver\\Team Share now'), `It is on ${pathMarker} now`);
  assert.equal(redactLocalPaths('Saved under C:\\Users\\Synthetic Owner\\My Documents for later'), `Saved under ${pathMarker} for later`);
  assert.equal(redactLocalPaths('open("C:\\Users\\Synthetic Owner\\notes final v2.txt") and read it'), `open("${pathMarker}") and read it`);
  assert.equal(redactLocalPaths("copy 'D:\\shared data\\in put' 'E:\\out put\\x'"), `copy '${pathMarker}' '${pathMarker}'`);
  // A file name ends a path, and a number on its own is never part of one.
  assert.equal(redactLocalPaths('python C:\\work\\calc.py Then 3 / 4'), `python ${pathMarker} Then 3 / 4`);
  assert.equal(redactLocalPaths('cd C:\\work\\build 3 / 4'), `cd ${pathMarker} 3 / 4`);
  // The profile folder itself and root's home.
  assert.equal(redactLocalPaths('The home is /Users/synthetic-owner on that Mac'), `The home is ${pathMarker} on that Mac`);
  assert.equal(redactLocalPaths('key in /root/.ssh/id_ed25519 was used'), `key in ${pathMarker} was used`);
  // In a tool's output `/home/name` alone is a path. In an answer it can be a route, and stays.
  assert.equal(redactLocalPaths('cwd: /home/synthetic-owner\nhome: /root', undefined, true), `cwd: ${pathMarker}\nhome: ${pathMarker}`);
  assert.equal(redactLocalPaths('The route /home/dashboard opens the overview'), 'The route /home/dashboard opens the overview');
  // JSON writes a forward slash as \/ .
  assert.equal(redactLocalPaths('{"cwd":"C:\\/Users\\/synthetic-owner\\/project","ok":true}'), `{"cwd":"${pathMarker}","ok":true}`);
  assert.equal(redactLocalPaths('cwd=C:\\/Users\\/synthetic-owner\\/project ok'), `cwd=${pathMarker} ok`);
  // Still not paths.
  for (const kept of ['pattern = "\\\\d+\\\\.\\\\d+"', 'print("\\\\alpha\\\\beta")', "it's a / b and that's all", '"a / b" and "c:d"', 'ratio = "3/4"']) {
    assert.equal(redactLocalPaths(kept), kept);
  }
});

test('long lines without a path are handled in linear time', () => {
  const line = 'x = ' + 'a / b + '.repeat(20_000) + '1';
  const started = performance.now();
  assert.equal(redactLocalPaths(line), line);
  assert.equal(redactLocalPaths('C:\\' + 'segment '.repeat(5_000)).startsWith(pathMarker), true);
  assert.ok(performance.now() - started < 2_000);
});

test('a kept delegation reply is sanitized first and then cut to the helper reply length', () => {
  // F6: the whole reply was kept without a limit. It is cut like external.reply, after the secrets are removed, so the
  // cut can never leave the start of a secret that the removal would no longer recognize.
  const secret = 'synthetic-secret-value-0123456789';
  const redact = (text: string) => text.replaceAll(secret, '[REDACTED]');
  const padding = 'x'.repeat(delegationReplyLimit - 10);
  const kept = keptDelegationReply(padding + secret + ' tail', redact);
  assert.equal(kept.length, delegationReplyLimit);
  assert.equal(kept, (padding + '[REDACTED] tail').slice(0, delegationReplyLimit));
  assert.ok(!kept.includes(secret.slice(0, 10)));
  assert.equal(keptDelegationReply('Short reply', redact), 'Short reply');
  // A cut through a surrogate pair leaves well-formed text.
  assert.ok(keptDelegationReply('a'.repeat(delegationReplyLimit - 1) + '😀', redact).isWellFormed());
});

test('paths inside a bound project folder or the bundled SDK stay usable in text an assistant receives', () => {
  // 1.0.56 field report: a sub-agent's result named a file by its absolute path inside the project. The orchestrator got
  // 〔路徑已遮蔽〕 and ran that marker in its next oep_terminal command, which failed; relative paths worked.
  const project = 'C:\\Work\\demo-project';
  const sdk = 'C:\\Programs\\OEP\\1.0.57\\sdk';
  const keep = [project, sdk];
  const identity = (text: string) => text;
  const kept = (text: string) => assert.equal(delegationSummaryText(text, identity, keep), text, text);
  kept('Run python C:\\Work\\demo-project\\tools\\check.py, then open C:/Work/demo-project/output/report.md.');
  kept('The project is C:\\Work\\demo-project.');
  kept('Use `C:\\Programs\\OEP\\1.0.57\\sdk\\bin\\oep-app.cmd validate my-app`.');
  kept('{"path":"C:\\\\Work\\\\demo-project\\\\my-app\\\\manifest.json"}');
  // Case and separators differ on Windows without naming another place.
  kept('c:/work/DEMO-PROJECT/my-app');
  // Everything else is masked as before: a sibling folder that only shares the prefix, the profile, another drive.
  assert.equal(delegationSummaryText('Copied C:\\Work\\demo-project2\\a.py and C:\\Users\\leo\\secret.txt', identity, keep),
    `Copied ${pathMarker} and ${pathMarker}`);
  assert.equal(delegationSummaryText('See D:\\Work\\demo-project\\a.py.', identity, keep), `See ${pathMarker}.`);
  // A bare drive or a share root is never a usable root, so it cannot unmask everything below it.
  assert.equal(delegationSummaryText('C:\\Users\\leo\\a.txt', identity, ['C:\\', '\\\\server']), pathMarker);
  // What OEP shows (a tool card) keeps masking every local path, also inside the project.
  assert.equal(redactLocalPaths('python C:\\Work\\demo-project\\tools\\check.py'), `python ${pathMarker}`);
  // A path written with both separators stays when all of it is inside the root.
  kept('Edit C:\\Work\\demo-project\\src/main.py next.');
  // Without a list of roots nothing is kept: an owner-facing error and a channel conversation mask every local path.
  assert.equal(summary('Open C:\\Work\\demo-project\\a.py'), `Open ${pathMarker}`);
});

// Review of 015ae96: a match that only starts inside a usable root carried other paths past the mask.
test('a quoted command line or a PATH value that only starts inside a usable root is masked whole', () => {
  const keep = ['C:\\Work\\demo'];
  const masked = (text: string) => delegationSummaryText(text, value => value, keep);
  assert.equal(masked('"C:\\Work\\demo\\a.py C:\\Users\\leo\\secret.txt"'), `"${pathMarker}"`);
  assert.equal(masked('`C:\\Work\\demo\\x.py --out C:\\Users\\leo\\Desktop\\y.txt`'), `\`${pathMarker}\``);
  assert.equal(masked("'C:\\Work\\demo\\a;C:\\Users\\leo\\b'"), `'${pathMarker}'`);
  assert.equal(masked('set PATH="C:\\Work\\demo\\bin;C:\\Users\\leo\\AppData\\Tool"'), `set PATH="${pathMarker}"`);
  assert.equal(masked('"C:\\Work\\demo\\a.py" "C:\\Users\\leo\\b.py"'), `"C:\\Work\\demo\\a.py" "${pathMarker}"`);
  // Other ways of putting a second path or a home folder after a kept start.
  for (const text of ['"C:\\Work\\demo\\a.py /home/leo/x"', '"C:\\Work\\demo\\a.py \\\\fileserver\\share\\x"', '"C:\\Work\\demo\\a.py ~/x"',
    '`C:\\Work\\demo\\x.py --out=C:\\Users\\leo\\y`', '"C:\\Work\\demo\\a.py,C:\\Users\\leo\\b"']) {
    const result = masked(text);
    assert.doesNotMatch(result, /leo|fileserver|~\/x/, `${text} -> ${result}`);
  }
  // Unquoted, a path in front of another one is masked on its own and the next is masked too.
  const both = masked('run C:\\Work\\demo\\x C:\\Users\\leo\\y');
  assert.doesNotMatch(both, /Users|leo/, both);
  assert.equal(redactLocalPaths('C:\\Work\\x C:\\Users\\leo\\secret.txt'), `${pathMarker} ${pathMarker}`);
  // One quoted path inside the root, spaces in its names included, stays.
  assert.equal(masked('"C:\\Work\\demo\\new folder\\a.py"'), '"C:\\Work\\demo\\new folder\\a.py"');
  assert.equal(masked('`C:\\Work\\demo\\x.py --out out.txt`'), '`C:\\Work\\demo\\x.py --out out.txt`');
});

test('a dot or dot-dot name never counts as inside a usable root', () => {
  const keep = ['C:\\Work\\demo'];
  const masked = (text: string) => delegationSummaryText(text, value => value, keep);
  for (const text of ['C:\\Work\\demo\\..\\..\\Users\\leo\\secret.txt', 'C:/Work/demo/../../Users/leo', 'C:\\Work\\demo\\.\\..\\other',
    '"C:\\Work\\demo\\..\\..\\Users\\leo"', 'C:\\Work\\demo\\...\\x', 'C:/Work/demo/a\\..\\..\\Users\\leo']) {
    assert.ok(masked(text).startsWith(pathMarker) || masked(text).startsWith(`"${pathMarker}`), `${text} -> ${masked(text)}`);
  }
  assert.equal(masked('C:\\Work\\demo\\..\\..\\Users\\leo\\secret.txt'), pathMarker);
  assert.equal(masked('C:/Work/demo/../../Users/leo'), pathMarker);
  // A root written with a dot name is not a usable root either.
  assert.equal(delegationSummaryText('C:\\Work\\demo\\a.py', value => value, ['C:\\Work\\demo\\..']), pathMarker);
});

test('the usable roots are those of the conversation the text goes to', () => {
  const roots = new Map([['session-a', ['C:\\Work\\project-a']], ['session-b', ['C:\\Work\\project-b']]]);
  setUsablePathRoots(session => roots.get(session) ?? []);
  try {
    const text = 'Edit C:\\Work\\project-a\\a.py and C:\\Work\\project-b\\b.py';
    assert.equal(delegationSummaryText(text, value => value, usablePathRoots('session-a')), `Edit C:\\Work\\project-a\\a.py and ${pathMarker}`);
    assert.equal(delegationSummaryText(text, value => value, usablePathRoots('session-b')), `Edit ${pathMarker} and C:\\Work\\project-b\\b.py`);
    assert.deepEqual(usablePathRoots(undefined), []);
    assert.equal(keptDelegationReply(text, value => value, usablePathRoots('session-a')), `Edit C:\\Work\\project-a\\a.py and ${pathMarker}`);
  } finally { setUsablePathRoots(() => []); }
});
