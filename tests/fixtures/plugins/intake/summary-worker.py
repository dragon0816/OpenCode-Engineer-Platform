from oep_plugin import progress, read_source


def run(request):
    assert set(request) == {"format", "kind", "source", "settings"}
    assert request["format"] == "oep.plugin.intake.work/v1"
    assert request["kind"] == "url"
    assert read_source(request["source"]).startswith(b"https://")
    progress(50)
    return {"handled": "url"}
