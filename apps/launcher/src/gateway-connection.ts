import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gatewayBuiltinSetupFile, gatewayRemoteSetupFile } from '../../../packages/contracts/src/gateway-handoff.ts';
import { gatewaySetup, prepareLocalGateway } from '../../adapter/src/http/gateway-setup.ts';
import { findBuiltinGateway, findGateway, isBuiltinHandoff } from '../../adapter/src/llm-gateway/detect.ts';
import type { GatewayHomes } from '../../adapter/src/llm-gateway/detect.ts';
import { gatewayAliases, gatewayCredentialValues } from '../../adapter/src/opencode/gateway.ts';
import type { CredentialEnvironment } from '../../adapter/src/runs/custom-mcp-credentials.ts';
import type { WebStore } from '../../adapter/src/runs/web-store.ts';

export async function startupGatewayConnection(data: string, store: WebStore, credentials: CredentialEnvironment,
  preferStored: boolean, homes: GatewayHomes, fetchGateway = fetch) {
  const previous = gatewayCredentialValues(preferStored ? credentials : undefined);
  if (existsSync(join(data, gatewayRemoteSetupFile))) return previous;
  const builtin = store.gatewayUsesBuiltin();
  const pending = join(data, gatewayBuiltinSetupFile);
  const selected = existsSync(pending);
  const unconfigured = !previous.url && !preferStored && !store.gatewaySetupSkipped();
  const setup = gatewaySetup(store, credentials, fetchGateway, previous);
  if (builtin || selected || unconfigured) {
    const found = await findBuiltinGateway(homes.oep);
    if (found) {
      const result = await prepareLocalGateway(setup, found, fetchGateway, true);
      if (result.save) {
        if (!builtin || selected || previous.key || previous.url !== result.connection.url) result.save();
        if (selected) rmSync(pending, { force: true });
        return result.connection;
      }
    }
    if (!builtin && await setup.hasWorkingConnection()) return previous;
    if (builtin && !selected) writeFileSync(pending, 'local');
    const defaultModel = store.defaultAlias() ?? gatewayAliases[0];
    // Older releases persisted a stopped gateway as active. Recover its saved remote connection when available.
    const remote = builtin ? setup.savedRemoteConnection() : undefined;
    if (remote) {
      const fallback = await setup.prepareHandoff({ ...remote, defaultModel, defaultToFirst: true });
      if (fallback.save) {
        fallback.save();
        return fallback.connection;
      }
    }
    let fallback: { url: string; key: string } | undefined;
    await findGateway(homes.oep ? join(homes.oep, 'handoff.json') : '', homes, fetchGateway, false, async found => {
      if (await isBuiltinHandoff(found, homes.oep)) return false;
      const result = await prepareLocalGateway(setup, found, fetchGateway, false, selected || builtin ? defaultModel : undefined);
      if (!result.save) return false;
      result.save();
      fallback = result.connection;
      return true;
    });
    if (fallback) return fallback;
    if (builtin) return { url: undefined, key: undefined };
  }
  return previous;
}
