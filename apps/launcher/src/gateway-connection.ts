import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { gatewayBuiltinSetupFile, gatewayRemoteSetupFile } from '../../../packages/contracts/src/gateway-handoff.ts';
import { gatewaySetup } from '../../adapter/src/http/gateway-setup.ts';
import { builtinGatewayConnection, findGateway, isBuiltinHandoff, localGatewayHealth, readGatewayKey } from '../../adapter/src/llm-gateway/detect.ts';
import type { GatewayHomes } from '../../adapter/src/llm-gateway/detect.ts';
import { gatewayCredentialValues } from '../../adapter/src/opencode/gateway.ts';
import type { CredentialEnvironment } from '../../adapter/src/runs/custom-mcp-credentials.ts';
import type { WebStore } from '../../adapter/src/runs/web-store.ts';

export async function startupGatewayConnection(data: string, store: WebStore, credentials: CredentialEnvironment,
  preferStored: boolean, homes: GatewayHomes, fetchGateway = fetch) {
  const previous = gatewayCredentialValues(preferStored ? credentials : undefined);
  if (existsSync(join(data, gatewayRemoteSetupFile))) return previous;
  const builtin = store.gatewayUsesBuiltin();
  const pending = join(data, gatewayBuiltinSetupFile);
  const selected = existsSync(pending);
  const unconfigured = (!previous.url || !previous.key) && !preferStored && !store.gatewaySetupSkipped();
  const setup = gatewaySetup(store, credentials, fetchGateway, previous);
  if (builtin || selected || unconfigured) {
    const local = await builtinGatewayConnection(homes.oep);
    if (local.url && local.key) {
      setup.wireBuiltin({ url: local.url, key: local.key });
      if (selected) rmSync(pending, { force: true });
      return local;
    }
    if (builtin) return local;
    if (selected) return previous;
  }
  if (unconfigured && homes.oep) {
    const { found } = await findGateway(join(homes.oep, 'handoff.json'), homes, fetchGateway);
    if (found?.keyFile && (found.source === 'health' || await localGatewayHealth(found, fetchGateway))) {
      const key = await readGatewayKey(found.keyFile, found.keyName).catch(() => undefined);
      if (key) {
        const candidate = { url: found.baseUrl, key };
        const handoff = await setup.prepareHandoff({ ...candidate, defaultModel: found.defaultModel,
          builtin: await isBuiltinHandoff(found, homes.oep) });
        if (handoff.save) {
          handoff.save();
          return candidate;
        }
      }
    }
  }
  return previous;
}
