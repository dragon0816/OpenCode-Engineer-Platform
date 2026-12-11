import assert from 'node:assert/strict';
import { brokerMcpName } from '../../apps/adapter/src/opencode/permissions.ts';
import { withReadyPeer } from '../../apps/adapter/src/opencode/sessions.ts';
import type { Runtime } from '../../apps/launcher/src/runtime.ts';
import { until } from '../../scripts/phase0/probe-http.ts';

export function waitForFixtureBroker(client: Runtime['client'], directory: string) {
  // A fresh OpenCode workspace connects its MCP catalog on demand. The synthetic model deliberately
  // calls fixed tools on its first request, so wait for that catalog before sending the turn.
  // Like the adapter (awaitBrokerReady), a peer check that missed its budget on a busy computer is re-verified.
  return until(async signal => {
    const { data } = await withReadyPeer(active => client.mcp.list({ location: { directory } }, { signal: active }), signal);
    return data.some(server => server.name === brokerMcpName && server.status.status === 'connected') ? true : undefined;
  });
}

export async function webAPI(pairURL: string) {
  const url = new URL(pairURL);
  const origin = url.origin;
  const ticket = new URLSearchParams(url.hash.slice(1)).get('pair');
  const response = await fetch(`${origin}/api/pair`, {
    method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ ticket }),
  });
  assert.equal(response.status, 200);
  const cookie = response.headers.get('set-cookie')!.split(';')[0];
  const { csrf } = await response.json();
  return {
    origin,
    // The pairing cookie, so a browser page can act as this same paired owner session.
    cookie,
    csrf,
    get: (path: string, signal?: AbortSignal) => fetch(origin + path, { headers: { cookie, 'x-oep-csrf': csrf }, signal }),
    post: (path: string, data: object, signal?: AbortSignal, headers?: Record<string, string>) => fetch(origin + path, {
      method: 'POST', headers: { cookie, origin, 'content-type': 'application/json', 'x-oep-csrf': csrf, ...headers },
      body: JSON.stringify(data), signal,
    }),
    upload: (path: string, name: string, data: string) => fetch(origin + path, {
      method: 'POST', headers: { cookie, origin, 'content-type': 'text/plain', 'x-oep-csrf': csrf,
        'x-oep-filename': encodeURIComponent(name) }, body: data,
    }),
    bytes: (path: string, name: string, data: Uint8Array<ArrayBuffer>) => fetch(origin + path, {
      method: 'POST', headers: { cookie, origin, 'content-type': 'application/octet-stream', 'x-oep-csrf': csrf,
        'x-oep-filename': encodeURIComponent(name) }, body: data,
    }),
  };
}
