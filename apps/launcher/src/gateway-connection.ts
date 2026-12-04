import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gatewayBuiltinSetupFile, gatewayRemoteSetupFile } from '../../../packages/contracts/src/gateway-handoff.ts';
import { gatewaySetup, prepareLocalGateway } from '../../adapter/src/http/gateway-setup.ts';
import { findBuiltinGateway, findGateway, isBuiltinHandoff, isLoopbackGateway, readGatewayKey, sameLocalGateway } from '../../adapter/src/llm-gateway/detect.ts';
import type { GatewayHomes } from '../../adapter/src/llm-gateway/detect.ts';
import { gatewayTokenValid } from '../../adapter/src/llm-gateway/control.ts';
import type { BuiltinGateway } from '../../adapter/src/llm-gateway/control.ts';
import { gatewayAliases, gatewayCredentialValues } from '../../adapter/src/opencode/gateway.ts';
import type { CredentialEnvironment } from '../../adapter/src/runs/custom-mcp-credentials.ts';
import type { WebStore } from '../../adapter/src/runs/web-store.ts';

export async function startupGatewayConnection(data: string, store: WebStore, credentials: CredentialEnvironment,
  preferStored: boolean, homes: GatewayHomes, fetchGateway = fetch, gateway?: Pick<BuiltinGateway, 'quickStatus'> | null,
  deferSelectedBuiltin = false) {
  const remoteSetup = existsSync(join(data, gatewayRemoteSetupFile));
  const builtin = store.gatewayUsesBuiltin();
  const pending = join(data, gatewayBuiltinSetupFile);
  const selected = existsSync(pending);
  // The adapter watcher verifies ownership and connects once the gateway serves its model catalog.
  if (deferSelectedBuiltin && !remoteSetup && (builtin || selected)) return { url: undefined, key: undefined };
  const previous = gatewayCredentialValues(preferStored ? credentials : undefined);
  if (remoteSetup) return previous;
  const unconfigured = !previous.url && !store.gatewayConnectionChanged() && !store.gatewaySetupSkipped();
  const previousAddress = previous.url ? URL.parse(previous.url) : null;
  const legacyAddress = previous.key && previousAddress && isLoopbackGateway(previousAddress) ? previousAddress.href : undefined;
  const setup = gatewaySetup(store, credentials, fetchGateway, previous);
  const found = builtin || selected || unconfigured || legacyAddress ? await findBuiltinGateway(homes.oep) : undefined;
  // Older installs stored the built-in URL and key without recording a connection source.
  const legacyBuiltin = !builtin && !selected && found?.keyFile && found.keyName && sameLocalGateway(legacyAddress, found) &&
    await readGatewayKey(found.keyFile, found.keyName).catch(() => undefined) === previous.key;
  if (builtin || selected || unconfigured || legacyBuiltin) {
    const observation = found ? await gateway?.quickStatus() : undefined;
    const view = observation?.view;
    if (found && view?.state === 'serving' && view.ours && view.managed && !view.issue &&
        Number(new URL(found.baseUrl).port) === view.port) {
      const result = await prepareLocalGateway(setup, found, fetchGateway, true);
      if (result.save) {
        const savedDefault = builtin ? store.defaultAlias() : undefined;
        const alias = savedDefault && result.catalog.ids.includes(savedDefault) ? savedDefault : undefined;
        if (!builtin || previous.key || previous.url !== result.connection.url) result.save(alias);
        else store.refreshBuiltinModelCatalog(result.catalog, gatewayAliases, alias ?? result.catalog.ids[0]);
        if (selected) rmSync(pending, { force: true });
        return { ...result.connection, catalog: result.catalog };
      }
    }
    // A selected and configured Built-in Gateway may still be starting at logon. Let the watcher adopt it
    // when it serves its own catalog, leaving any saved alternative available for an explicit switch.
    if ((builtin || selected || legacyBuiltin) && view?.installed &&
        (observation?.raw?.ok !== true || view.managed && view.configured && gatewayTokenValid(observation.raw))) {
      if (!selected) writeFileSync(pending, 'local');
      return { url: undefined, key: undefined };
    }
    const previousMatchesBuiltin = sameLocalGateway(previousAddress?.href, found);
    if (!builtin && !previousMatchesBuiltin && await setup.hasWorkingConnection()) return previous;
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
    await findGateway(homes.oep ? join(homes.oep, 'handoff.json') : '', homes, fetchGateway, false, async candidate => {
      if (sameLocalGateway(candidate.baseUrl, found) || await isBuiltinHandoff(candidate, homes.oep)) return false;
      const result = await prepareLocalGateway(setup, candidate, fetchGateway, false, selected || builtin ? defaultModel : undefined);
      if (!result.save) return false;
      result.save();
      fallback = result.connection;
      return true;
    });
    if (fallback) return fallback;
    if (builtin || previousMatchesBuiltin) return { url: undefined, key: undefined };
  }
  return previous;
}
