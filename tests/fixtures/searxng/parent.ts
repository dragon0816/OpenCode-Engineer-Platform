// Starts the synthetic SearXNG from a separate Node process, prints its PID and waits to be killed.
import { LocalSearxng } from '../../../apps/launcher/src/searxng.ts';

const [root, executable, launcher, template] = process.argv.slice(2);
const searxng = new LocalSearxng({ root, executable, args: ['-I', '-B', launcher], template });
await searxng.ensure(AbortSignal.timeout(30_000));
console.log(String(searxng.pid));
setInterval(() => {}, 60_000);
