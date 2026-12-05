import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { test } from 'node:test';
import ts from 'typescript';

function* sources(path: string): Generator<string> {
  if (path === 'apps/web/vendor' || /(?:^|\/)node_modules$/.test(path)) return;
  if (statSync(path).isDirectory()) {
    for (const entry of readdirSync(path)) yield* sources(`${path}/${entry}`);
  } else if (/\.[cm]?[jt]s$/.test(path) && !/\.test\.[cm]?[jt]s$/.test(path)) yield path;
}

// These methods subscribe to DevTools events, start the checked loopback proxy,
// or bind JavaScript callbacks.
const localMethods = new Map([
  ['apps/launcher/src/browser-search.ts', ['chain.listen']],
  ['apps/launcher/src/web-edge.ts', ['proxy.listen', 'browser.listen', 'tab.listen']],
  ['apps/launcher/src/agent-browser.ts', ['tab.listen']],
  ['apps/launcher/src/rendered-read.ts', ['tab.listen']],
  ['apps/adapter/src/runs/browser-operate.ts', ['this.browser.listen']],
  ['apps/adapter/src/runs/workflow-web.ts', ['tab.listen']],
  ['apps/adapter/src/main.ts', ['pluginRuntime.runEvent.bind']],
  ['apps/adapter/src/bi/service.ts', [
    'store.reviewBase.bind', 'store.hasReview.bind', 'store.uploadReviewSource.bind', 'store.reviewSource.bind',
    'store.stage.bind', 'store.installReviewSchema.bind', 'store.enqueueBi.bind', 'store.runBi.bind', 'store.biCompleted.bind',
  ]],
  ['apps/adapter/src/runs/external-direct.ts', ['relay?.relay?.bind']],
]);

const loopbackHosts = new Set(['127.0.0.1', '::1', 'localhost']);

function isLoopback(node: ts.Node | undefined) {
  if (!node) return false;
  if (ts.isStringLiteralLike(node)) return loopbackHosts.has(node.text);
  // Some shipped sources assemble the IPv4 literal from its octets.
  return node.getText().replace(/\s/g, '') === "[127,0,0,1].join('.')";
}

test('OEP uses loopback TCP listeners except for the configured KB LAN ingress, and no UDP sockets', () => {
  const paths = ['apps', 'packages', 'scripts/windows', 'scripts/plugins', 'scripts/knowledge',
    'scripts/phase0/probe-http.ts', 'scripts/phase0/probe-listeners.ts',
    'scripts/phase0/probe-redaction.ts', 'scripts/phase0/secret-scan.mjs'];
  const errors: string[] = [];
  for (const path of paths.flatMap(root => [...sources(root)])) {
    const file = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true);
    const constants = new Map<string, ts.Expression>();
    const collect = (node: ts.Node) => {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer &&
          (node.parent.flags & ts.NodeFlags.Const)) constants.set(node.name.text, node.initializer);
      ts.forEachChild(node, collect);
    };
    collect(file);
    const value = (node: ts.Expression | undefined) => node && ts.isIdentifier(node) ? constants.get(node.text) : node;
    const report = (node: ts.Node, reason: string) => {
      const { line } = file.getLineAndCharacterOfPosition(node.getStart(file));
      errors.push(`${path}:${line + 1} ${reason}`);
    };
    const check = (node: ts.Node) => {
      if (ts.isStringLiteralLike(node)) {
        if (/^(?:node:)?dgram$/.test(node.text)) report(node, 'uses the UDP socket module');
        const address = /^--remote-debugging-address=(.*)$/.exec(node.text)?.[1];
        if (address !== undefined && !loopbackHosts.has(address)) report(node, 'uses a non-loopback debugging address');
      }
      if (ts.isCallExpression(node)) {
        const callee = node.expression;
        const method = ts.isPropertyAccessExpression(callee) ? callee.name.text :
          ts.isElementAccessExpression(callee) && ts.isStringLiteralLike(callee.argumentExpression) ? callee.argumentExpression.text :
          ts.isIdentifier(callee) ? callee.text : undefined;
        const [firstArgument, secondArgument] = node.arguments;
        if (method === 'appendSwitch' && firstArgument && ts.isStringLiteralLike(firstArgument) &&
            firstArgument.text === 'remote-debugging-address' && !isLoopback(value(secondArgument))) {
          report(node, 'uses a non-loopback debugging address');
        }
        if ((method === 'listen' || method === 'bind') && !localMethods.get(path)?.includes(callee.getText(file))) {
          const first = value(firstArgument);
          const namedPipe = path === 'apps/launcher/src/browser.ts' && callee.getText(file) === 'lock.listen' &&
            first && ts.isTemplateExpression(first) && first.head.text.startsWith('\\\\.\\pipe\\');
          const kbLan = path === 'apps/kb-server/src/server.ts' && callee.getText(file) === 'lan.listen' &&
            firstArgument?.getText(file) === 'config.apiPort' && secondArgument?.getText(file) === 'config.host';
          const host = first && ts.isObjectLiteralExpression(first) ? first.properties.findLast(property =>
            !ts.isPropertyAssignment(property) || property.name.getText(file).replace(/^['"]|['"]$/g, '') === 'host') : undefined;
          const address = first && ts.isObjectLiteralExpression(first) ?
            host && ts.isPropertyAssignment(host) ? host.initializer : undefined : secondArgument;
          if (!namedPipe && !kbLan && !isLoopback(value(address))) report(node, `${method} requires an explicit loopback host`);
        }
      }
      ts.forEachChild(node, check);
    };
    check(file);
  }
  assert.deepEqual(errors, []);
});
