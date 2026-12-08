"""Built-in conversion Skill. Its entry point is the one every conversion Skill uses: convert(kind, data, projection)."""


def convert(kind, data, projection):
    # The built-in readers already produced the projection, so the built-in Skill keeps it unchanged.
    return projection


def run(kind, data, charset, recognize, remove_clutter):
    """Host-only entry that runs the bundled readers. A copied Skill does not need it."""
    import importlib

    return importlib.import_module("convert").convert(kind, data, charset, recognize, remove_clutter, rich=True)
