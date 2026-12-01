import { validateHeaderName, validateHeaderValue } from 'node:http';
import { request } from 'node:https';
import { pinIpv4 } from '../../../../packages/knowledge/src/bi/link-intake.ts';
import { PluginError, requirePlugin } from './zip.ts';

const methods = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'];
const restrictedHeader = /^(?:host|connection|content-length|transfer-encoding|upgrade|expect|trailer|te|via|forwarded|accept-encoding|keep-alive|proxy-.*|x-forwarded-.*)$/i;
const requestLimit = 8 * 1024 * 1024;
export const networkFrameLimit = Math.ceil(requestLimit / 3) * 4 + 24 * 1024;
const responseLimit = 512 * 1024;
const transport = { pin: pinIpv4, request };

export async function pluginRequest(hosts: string[], params: Record<string, unknown>, stop: AbortSignal, io = transport) {
  const { url, method = 'GET', headers = {}, bodyBase64, ...extra } = params;
  requirePlugin(!Object.keys(extra).length && typeof url === 'string' && url.length <= 4096 && /^https:\/\//.test(url) &&
    !/[\u0000-\u0020\u007f\\]/.test(url) && typeof method === 'string' && methods.includes(method), 'runtime-input');
  const target = URL.parse(url);
  requirePlugin(target && target.protocol === 'https:' && !target.username && !target.password &&
    !target.port && !target.hash && hosts.includes(target.hostname), 'runtime-forbidden');
  requirePlugin(headers && typeof headers === 'object' && !Array.isArray(headers) &&
    Object.keys(headers).length <= 32 && Buffer.byteLength(JSON.stringify(headers)) <= 16 * 1024, 'runtime-input');
  const outgoing: Record<string, string> = Object.create(null);
  for (const [name, value] of Object.entries(headers)) {
    const key = name.toLowerCase();
    requirePlugin(!restrictedHeader.test(key) && !Object.hasOwn(outgoing, key) && typeof value === 'string', 'runtime-input');
    try { validateHeaderName(key); validateHeaderValue(key, value); }
    catch { throw new PluginError('runtime-input'); }
    outgoing[key] = value;
  }
  let body: Buffer | undefined;
  if (bodyBase64 !== undefined) {
    requirePlugin(method !== 'GET' && method !== 'HEAD' && typeof bodyBase64 === 'string' &&
      bodyBase64.length <= Math.ceil(requestLimit / 3) * 4, 'runtime-input');
    body = Buffer.from(bodyBase64, 'base64');
    requirePlugin(body.length <= requestLimit && body.toString('base64') === bodyBase64, 'runtime-input');
    outgoing['content-length'] = String(body.length);
  }
  outgoing['accept-encoding'] = 'identity';
  const signal = AbortSignal.any([stop, AbortSignal.timeout(15_000)]);
  try {
    const address = await io.pin(target.hostname, false, signal);
    return await new Promise<{ status: number; contentType: string | null; bodyBase64: string }>((resolve, reject) => {
      // Use the checked address for this socket while TLS verifies the declared hostname. Never follow redirects.
      const upstream = io.request(target, { signal, family: 4, method, headers: outgoing, agent: false, rejectUnauthorized: true,
        lookup: (_host, _options, callback) => callback(null, address, 4),
      }, response => {
        const status = response.statusCode ?? 0;
        const encoding = response.headers['content-encoding'];
        const fail = () => reject(new PluginError('network-failed'));
        response.on('error', fail);
        response.on('aborted', fail);
        if (!status || status >= 300 && status < 400 || encoding && encoding !== 'identity') {
          fail();
          response.destroy();
          return;
        }
        let bytes = 0;
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => {
          bytes += chunk.length;
          if (bytes > responseLimit) {
            fail();
            response.destroy();
          } else chunks.push(chunk);
        });
        response.on('end', () => resolve({ status, contentType: response.headers['content-type'] ?? null,
          bodyBase64: Buffer.concat(chunks).toString('base64') }));
      });
      upstream.on('error', reject);
      upstream.end(body);
    });
  } catch {
    stop.throwIfAborted();
    throw new PluginError('network-failed');
  }
}
