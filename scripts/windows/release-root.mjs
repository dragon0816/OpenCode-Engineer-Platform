import { fileURLToPath } from 'node:url';

// The offline data tools load modules that read release files, such as SQL definitions, through
// OEP_REPO_ROOT and otherwise the working directory. Maintenance can run them from any folder, so the
// tools import this module first: it names the release that holds them before those modules load.
process.env.OEP_REPO_ROOT ??= fileURLToPath(new URL('../..', import.meta.url));
