import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo, type Socket } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { GitRunner } from '../../apps/adapter/src/knowledge-git/git.ts';
import { waitForExit } from '../../scripts/phase0/probe-http.ts';

test('cancelling Git clears locks only inside the owned checkout', { timeout: 30_000 }, async () => {
  const parent = resolve('.phase0');
  mkdirSync(parent, { recursive: true });
  const root = mkdtempSync(join(parent, 'git-stop-'));
  const checkouts = join(root, 'owned');
  const git = new GitRunner(root, { checkouts });
  const owned = join(checkouts, 'checkout', '.git');
  const user = join(root, 'user', '.git');
  const locks = ['index.lock', 'refs/oep/remote.lock'];
  const listener = createServer();
  const sockets = new Set<Socket>();
  listener.on('connection', socket => {
    sockets.add(socket);
    socket.on('error', () => socket.destroy());
    socket.once('close', () => sockets.delete(socket));
  });
  try {
    for (const path of [user, owned]) {
      mkdirSync(dirname(path), { recursive: true });
      await git.run(['init', '--template=', dirname(path)]);
    }
    listener.listen(0, '127.0.0.1');
    await once(listener, 'listening');
    const { port } = listener.address() as AddressInfo;
    for (const path of [user, owned]) {
      const stop = new AbortController();
      const connected = once(listener, 'connection');
      const transfer = git.run(['fetch', '--', `https://127.0.0.1:${port}/fixture.git`, '+refs/heads/main:refs/oep/remote'],
        { gitDir: path, signal: stop.signal });
      try {
        assert.ok(await waitForExit(Promise.race([connected, transfer]), 5000), 'Git did not connect');
        for (const lock of locks) {
          const file = join(path, lock);
          mkdirSync(dirname(file), { recursive: true });
          writeFileSync(file, '');
        }
        if (path === user) symlinkSync(user, join(owned, 'linked-metadata'), process.platform === 'win32' ? 'junction' : 'dir');
      } finally {
        stop.abort();
      }
      await assert.rejects(transfer, { reason: 'cancelled' });
    }
    for (const lock of locks) {
      assert.equal(existsSync(join(owned, lock)), false, lock);
      assert.equal(existsSync(join(user, lock)), true, lock);
    }
    assert.ok(existsSync(join(owned, 'HEAD')));
  } finally {
    for (const socket of sockets) socket.destroy();
    listener.close();
    rmSync(root, { recursive: true, force: true });
  }
});
