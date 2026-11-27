def run(request):
    """Return a fixed, synthetic greeting from the OEP worker entry point."""
    return {"message": "Hello from a synthetic OEP plugin."}
