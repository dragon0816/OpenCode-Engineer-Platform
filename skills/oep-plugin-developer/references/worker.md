# Controlled Python worker

Ship Python source under `payload/`. Expose `run(input)` and return one JSON-serializable result with finite numbers. OEP launches the verified package through `workers/plugins/bootstrap.py`; you supply the function and the bootstrap owns the transport. Keep the payload small and use the standard library where practical. For approved dependencies declare distribution and import module. The host stages existing dependency files from its Python 3.12 environment. Packages cannot run pip at install time or ship wheels, compiled payloads, or executables alongside a worker.

```python
def run(request):
    return {"message": "Hello from a synthetic OEP plugin."}
```

When an operation needs a broker, import `oep_plugin` inside the worker. The host injects `call(method, **params)`, `BrokerError`, `progress(percent)`, `read_source(id)`, `read_data(path)`, `write_data(path, data)` and `post_event(event_type, payload)`. See the [event mailbox contract](events.md) for posting and validating events. For unit tests, inject a fake module or isolate the pure transformation from the adapter.

The bootstrap proves isolation, signals readiness, and receives the entry path and input. It handles newline-delimited JSON, sequential JSON-RPC 2.0 requests with monotonic IDs, safe broker error codes and a final `{"result": ...}` frame. Generic jobs have a 32,000-byte input limit, a 256 KiB transport frame limit and a 512-call budget. Model, data and review operations have additional limits. Start with small inputs and outputs and use monotonic integer progress from 0 through 99. OEP sets 100 on success. Avoid transport output or tracebacks as user feedback.

Run only through Windows AppContainer and a supervised Job Object for integration tests. The host limits the environment, stages verified payload and dependency bytes, gives the worker read-only code and inputs and writable run output, and probes denied network and out-of-scope file access. Failure to establish isolation blocks execution. Use selected sources and documented brokers, no direct sockets, shell, subprocesses, secrets, or unscoped file paths. Do not change the bootstrap, grant scope, or isolation checks to run a plugin. Unit execution of a pure function does not verify sandboxing.
