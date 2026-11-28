import csv
from oep_plugin import progress, read_source


def run(request):
    assert request["kind"] == "file"
    assert request["settings"] == {"sheet": "Synthetic Sheet", "delimiter": ","}
    rows = list(csv.reader(read_source(request["source"]).decode().splitlines()))
    assert rows == [["device", "count"], ["SYN-1", "3"]]
    progress(75)
    return {"handled": "table"}
