"""OEP's built-in LLM gateway.

Ported from AEP src/llm_gateway at 861d0c0ca0813073f3944d4aff88818980beff2a
(the owner's public AEP repository). A LiteLLM proxy on this computer in front
of the upstream chat service named in `oep-gateway.json` or in Settings, so
OEP and coding agents reach a model with one local key.

Everything here except `launcher` and `patch` uses only the standard library:
the gateway runs in its own Python environment (the gateway runtime folder),
and the control commands run in OEP's bundled Python, where LiteLLM is not
installed. The repository holds no upstream address: it comes only from
configuration.
"""

#: The LiteLLM release the streaming patch was verified with. `patch.apply`
#: refuses to guess on any other version's internals, and the bundle pins
#: exactly this one.
PINNED_LITELLM_VERSION = "1.94.1"
DEFAULT_PORT = 4000
#: Where the gateway listens unless LAN access is allowed.
LOOPBACK = "127.0.0.1"
#: Where it listens when the owner allowed other computers on the local network.
ALL_ADDRESSES = "0.0.0.0"
