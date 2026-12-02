# Entry point of OEP's built-in LLM gateway (workers/python/oep_gateway). The embeddable Python ignores PYTHONPATH,
# so this puts the gateway runtime's own site-packages (processing .pth files, which pywin32 needs) and this folder
# on sys.path, then runs the command line. In the repository there is no site-packages folder: control commands use
# the standard library only.
import sys

# A manual repair can run this from an installed version. The managed launcher supplies a cache prefix.
if sys.pycache_prefix is None:
    sys.dont_write_bytecode = True

import os  # noqa: E402
import site  # noqa: E402

here = os.path.dirname(os.path.abspath(__file__))
packages = os.path.join(here, 'Lib', 'site-packages')
if os.path.isdir(packages):
    site.addsitedir(packages)
if here not in sys.path:
    sys.path.insert(0, here)

from oep_gateway.cli import main  # noqa: E402

raise SystemExit(main())
