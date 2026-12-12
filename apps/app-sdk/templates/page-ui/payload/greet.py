def run(request):
    """Return a synthetic greeting for the name the page sends (request is the page's jobs.start input)."""
    name = request.get("name") if isinstance(request, dict) else None
    if not isinstance(name, str) or not name.strip():
        name = "OEP"
    return {"message": "Hello, " + name.strip()[:80] + "!"}
