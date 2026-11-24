import { certificateFingerprint, endpointOrigin, portalRoutes, ShareTransport } from '../../apps/adapter/src/share-platform/transport.ts';

const url = process.env.OEP_SHARE_PLATFORM_URL;
if (!url) {
  console.log(JSON.stringify({ responses: 0, skipped: 1 }));
} else {
  const status: { landing?: number; health?: number; responses: number } = { responses: 0 };
  try {
    const transport = new ShareTransport();
    const pin = process.env.OEP_SHARE_PLATFORM_FINGERPRINT;
    const endpoint = { origin: endpointOrigin(url), fingerprint: pin ? certificateFingerprint(pin) : undefined };
    status.landing = (await transport.request(endpoint, portalRoutes.landing, undefined, undefined, 0)).status;
    status.responses++;
    status.health = (await transport.request(endpoint, portalRoutes.health, undefined, undefined, 0)).status;
    status.responses++;
    if (status.landing !== 200 || status.health !== 200) process.exitCode = 1;
  } catch { process.exitCode = 1; }
  console.log(JSON.stringify(status));
}
