import { docsTool } from '../opencode/product-tools.ts';
import { biQueryTool, delegateTool, knowledgeTool, listSpecialistsTool, searxngTool, webReadTool, webSearchTool } from '../opencode/permissions.ts';

/**
 * Lookups whose result cannot change within a turn because of the turn itself. Tools that act, observe changing state
 * (browser, terminal, status, proposals, Workflows) or write files always run again.
 */
export const repeatableLookups: ReadonlySet<string> = new Set([webSearchTool, webReadTool, searxngTool, knowledgeTool, biQueryTool, docsTool,
  listSpecialistsTool, 'oep_capability_catalog', 'oep_capability_format']);

/**
 * Tools that change what a lookup returns. A delegation changes the availability the specialist listing reports, so a
 * listing after it runs again instead of repeating the answer from before the delegation.
 */
export const lookupChanges: ReadonlyMap<string, readonly string[]> = new Map([[delegateTool, [listSpecialistsTool]]]);

export const repeatNote = 'Same call as earlier in this turn: this is its earlier result. Answer from it instead of calling the tool again.';

function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
      .map(([key, entry]) => [key, stable(entry)]));
  }
  return value;
}

/**
 * Answers an identical repeated lookup in the same turn from its first result instead of running it again. This is not a
 * limit: the model may call any tool as often as it needs; only the exact same lookup is not repeated.
 */
export function answerRepeats<A, R>(run: (name: string, args: A, signal: AbortSignal) => R | Promise<R>,
  repeated?: (name: string) => void, lookups = repeatableLookups, changes = lookupChanges) {
  const results = new Map<string, Promise<R>>();
  return async (name: string, args: A, signal: AbortSignal): Promise<R> => {
    for (const changed of changes.get(name) ?? []) {
      for (const key of results.keys()) if (key.startsWith(changed + '\0')) results.delete(key);
    }
    if (!lookups.has(name)) return run(name, args, signal);
    const key = name + '\0' + JSON.stringify(stable(args));
    const earlier = results.get(key);
    if (earlier) {
      const result = await earlier;
      repeated?.(name);
      return result && typeof result === 'object' && !Array.isArray(result) ? { ...result, repeated: repeatNote } as R : result;
    }
    const first = Promise.resolve().then(() => run(name, args, signal));
    results.set(key, first);
    // A failed or stopped lookup may be tried again.
    first.catch(() => { if (results.get(key) === first) results.delete(key); });
    return first;
  };
}
