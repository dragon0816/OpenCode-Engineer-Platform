import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gatewayBuiltinSetupFile, gatewayRemoteSetupFile } from '../../../packages/contracts/src/gateway-handoff.ts';
import { gatewaySetup, prepareLocalGateway } from '../../adapter/src/http/gateway-setup.ts';
import { findBuiltinGateway, findGateway, isBuiltinHandoff, isLoopbackGateway, readGatewayKey, sameLocalGateway } from '../../adapter/src/llm-gateway/detect.ts';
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
  const unconfigured = !previous.url && !store.gatewayConnectionChanged() && !store.gatewaySetupSkipped();
  const previousAddress = previous.url ? URL.parse(previous.url) : null;
  const legacyAddress = previous.key && previousAddress && isLoopbackGateway(previousAddress) ? previousAddress.href : undefined;
  const setup = gatewaySetup(store, credentials, fetchGateway, previous);
  const found = builtin || selected || unconfigured || legacyAddress ? await findBuiltinGateway(homes.oep) : undefined;
  // Older installs stored the built-in URL and key without recording a connection source.
  const legacyBuiltin = !builtin && !selected && found?.keyFile && found.keyName && sameLocalGateway(legacyAddress, found) &&
    await readGatewayKey(found.keyFile, found.keyName).catch(() => undefined) === previous.key;
  if (builtin || selected || unconfigured || legacyBuiltin) {
    if (found) {
      const result = await prepareLocalGateway(setup, found, fetchGateway, true);
      if (result.save) {
        const savedDefault = builtin ? store.defaultAlias() : undefined;
        const alias = savedDefault && result.catalog.ids.includes(savedDefault) ? savedDefault : undefined;
        if (!builtin || previous.key || previous.url !== result.connection.url) result.save(alias);
        else store.refreshBuiltinModelCatalog(result.catalog, gatewayAliases, alias ?? result.catalog.ids[0]);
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
