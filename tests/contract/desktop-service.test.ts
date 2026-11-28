import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { nodeChildEnvironment } from '../../apps/adapter/src/node-child.ts';
import { desktopChannel, shellMessage, type ServiceMessage } from '../../apps/launcher/src/desktop-channel.ts';
import { startupFailure } from '../../apps/launcher/src/web.ts';

class FakePort extends EventEmitter {
  sent: ServiceMessage[] = [];
  connected = true;
  unrefs = 0;
  channel = { unref: () => { this.unrefs++; } };
  send = (message: ServiceMessage, callback: (error: Error | null) => void) => {
    this.sent.push(structuredClone(message));
    queueMicrotask(() => callback(null));
    return true;
  };
}

test('Node children of the Electron-hosted service run as plain Node', () => {
  assert.deepEqual(nodeChildEnvironment({ ...process.versions, electron: '45.5.0' }), { ELECTRON_RUN_AS_NODE: '1' });
  const plain = { ...process.versions } as NodeJS.ProcessVersions & { electron?: string };
  delete plain.electron;
  assert.deepEqual(nodeChildEnvironment(plain), {});
});

test('the desktop channel accepts only the stop and pair shell messages', () => {
  assert.deepEqual(shellMessage({ type: 'stop' }), { type: 'stop' });
  assert.deepEqual(shellMessage({ type: 'pair', id: 7 }), { type: 'pair', id: 7 });
  for (const value of [undefined, null, 'stop', { type: 'stop', extra: 1 }, { type: 'pair' }, { type: 'pair', id: 1.5 },
    { type: 'pair', id: 2, url: 'http://127.0.0.1/' }, { type: 'open', url: 'https://example.invalid/' }]) {
    assert.equal(shellMessage(value), undefined);
  }
});

test('the desktop channel hands off pairing URLs and stop requests over the private pipe', async () => {
  const port = new FakePort();
  const channel = desktopChannel(port);
  assert.equal(port.unrefs, 1);
  let stops = 0;
  let pairURL: string | undefined = 'http://127.0.0.1:1234/#pair=first';
  channel.attach(() => { stops++; }, () => pairURL);
  await channel.ready('http://127.0.0.1:1234/#pair=initial');
  await channel.reopen();
  port.emit('message', { type: 'pair', id: 3 });
  pairURL = undefined;
  port.emit('message', { type: 'pair', id: 4 });
  port.emit('message', { type: 'unknown' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(port.sent, [
    { type: 'ready', url: 'http://127.0.0.1:1234/#pair=initial' },
    { type: 'reopen' },
    { type: 'pair', id: 3, url: 'http://127.0.0.1:1234/#pair=first' },
    { type: 'pair', id: 4 },
  ]);
  assert.equal(stops, 0);
  port.emit('message', { type: 'stop' });
  assert.equal(stops, 1);
  channel.close();
  port.emit('message', { type: 'stop' });
  assert.equal(stops, 1);
});

test('a shell that disappears stops the service, even before the service attached', async () => {
  const port = new FakePort();
  const channel = desktopChannel(port);
  port.connected = false;
  port.emit('disconnect');
  let stops = 0;
  channel.attach(() => { stops++; }, () => undefined);
  assert.equal(stops, 1);
  await channel.failed('ignored');
  assert.deepEqual(port.sent, []);
  assert.throws(() => desktopChannel(Object.assign(new EventEmitter(), { send: undefined })), /IPC channel/);
});

test('startup failures keep their user-facing wording for the desktop shell', () => {
  assert.equal(startupFailure(new Error('執行紀錄資料庫版本比程式新。請更新')), '資料庫版本比程式新。請使用新版程式或先回退資料。');
  assert.equal(startupFailure(new Error('OEP 升級或回退尚未完成。請先執行回退。')), 'OEP 升級或回退尚未完成。請先執行回退。');
  assert.equal(startupFailure(new Error('C:\\secret\\path failed')),
    'OEP could not start or stop. Check the local OEP data directory and the setup instructions.');
});
