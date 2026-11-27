def run(request):
    """Return a fixed, synthetic greeting from the OEP worker entry point."""
    from oep_plugin import post_event

    greeting = {"message": "Hello from a synthetic OEP plugin."}
    post_event("example.hello.greeting", greeting)
    return greeting
