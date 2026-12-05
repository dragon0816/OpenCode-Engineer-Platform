"""Project a source through the bundled readers and OCR callback."""

from convert import convert


def run(kind, data, charset, recognize, remove_clutter):
    return convert(kind, data, charset, recognize, remove_clutter, rich=True)
