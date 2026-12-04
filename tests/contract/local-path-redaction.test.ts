import assert from 'node:assert/strict';
import { test } from 'node:test';
import { credentialMarker, delegationSummaryText, pathMarker, redactLocalPaths, urlMarker } from '../../apps/adapter/src/runs/local-path-redaction.ts';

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

test('long lines without a path are handled in linear time', () => {
  const line = 'x = ' + 'a / b + '.repeat(20_000) + '1';
  const started = performance.now();
  assert.equal(redactLocalPaths(line), line);
  assert.equal(redactLocalPaths('C:\\' + 'segment '.repeat(5_000)).startsWith(pathMarker), true);
  assert.ok(performance.now() - started < 2_000);
});
