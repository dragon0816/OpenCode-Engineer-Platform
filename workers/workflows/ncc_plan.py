"""Resolve a plan and render its selected DOCX template inside the OEP worker.

Adapted from AEP src/capabilities/ncc_plan/{planning,contracts,handlers}.py.
Source: dragon0816/agentic-engineering-platform@861d0c0ca0813073f3944d4aff88818980beff2a
"""

import base64
import json
import re
from pathlib import Path

from oep_plugin import call
from ncc_document import render
import ncc_rules as rules


SYSTEM_FIELDS = {
    "transmitter": "transmitter", "amplifier": "amplifier", "mixer": "mixer", "sat_decoder": "satDecoder",
    "sat_antenna": "satAntenna", "gps_antenna": "gpsAntenna", "dvbt_antenna": "dvbtAntenna", "aircon": "aircon",
    "voltage_stabiliser": "voltageStabiliser", "ups": "ups", "isolation_transformer": "isolationTransformer",
}


def prepare(root, request, available_photos):
    catalogue = json.loads((root / "catalogue.json").read_text(encoding="utf-8-sig"))
    station = next((row for row in catalogue["stations"] if str(row.get("station") or "").strip() == request["station"]), None)
    if station is None:
        raise rules.JobError("Unknown station")
    station = {**station, **{key: str(station.get(key) or "").strip()
                              for key in ("station", "location", "authority", "builtYear", "area")}}
    defaults = catalogue.get("document") or {}
    systems = catalogue.get("systems") or []
    if len(systems) > 64:
        raise rules.JobError("Too many systems")
    installed = station.get("systems") or (catalogue.get("stationSystems") or {}).get(station["station"])
    if installed:
        names = {entry["system"]: entry for entry in systems}
        systems = [names.get(name, {"system": name}) for name in installed]
    channels = [item for item in re.split(r"[,\s]+", request.get("channels") or "") if item]
    channels = channels or list(station.get("channels") or defaults.get("defaultChannels") or [])
    if not channels or len(channels) > 40 or not all(isinstance(channel, str) and len(channel) <= 40 for channel in channels):
        raise rules.JobError("Choose valid channels")
    service_channels = list(station.get("serviceChannels") or defaults.get("serviceChannels") or channels)
    if len(service_channels) > 80:
        raise rules.JobError("Too many service channels")
    ticks = {catalogue_name: request.get(name, False) is True for name, catalogue_name in SYSTEM_FIELDS.items()}
    power = str(station.get("power") or defaults.get("power") or "").strip()
    model = str(station.get("equipmentModel") or defaults.get("equipmentModel") or "").strip()
    selection = rules.selection_from_ticks(systems, ticks, len(channels), power)
    date = rules.date_in_slashes(request.get("completion_date") or defaults.get("completionDate") or "")
    confirm = rules.date_in_words(request.get("confirm_date") or "")
    service_rows, total = rules.service_rows(selection, catalogue.get("prices") or [], catalogue.get("outcomes") or {},
                                             date, catalogue.get("displayNames") or {})
    spelling = defaults.get("spelling") or {}
    authority = rules.prefer_spelling(rules.authority_line(station["location"], station["authority"]), spelling)
    area = rules.prefer_spelling(rules.service_area(station["location"], station["area"]), spelling)
    population = f"{station['population']:,}" if isinstance(station.get("population"), int) else "＿＿"
    planned_name = f"{defaults.get('planYear', '')} {station['station']}改善服務規劃 {model} {power}{len(channels)}台.docx".strip()
    expected = rules.photo_names(channels)
    missing = [name for name in expected if name not in available_photos]
    introductions = catalogue.get("faultIntro") or {}
    intro = next((introductions[rules.normalise_item(item)] for item, _quantity in selection
                  if rules.normalise_item(item) in introductions), "")
    contractor = defaults.get("contractor")
    document = {
        "authority_line": "標的區域所在機關：" + authority,
        "title_line": f"標的區域\t{station['authority']}{station['station']}",
        "contractor_line": "履約廠商：" + str(contractor) if contractor else "",
        "channel_sentence": rules.channel_sentence(service_channels, catalogue.get("channelNames") or {},
                                                    int(defaults.get("programmeCount") or 0)),
        "start_year_line": f"1、數位無線電視服務提供起始年度：{station['builtYear']}年度。",
        "area_line": f"2、服務區域：{area or '＿＿'}，可服務人口數約{population}人。",
        "confirm_line": ("（一）標的區域仍有機關或民眾有接收數位無線電視訊號需求，且標的區域所轄權責機關"
                         f"{authority}{confirm}確認有改善需求，爰本案即規畫辦理改善服務。" if confirm else ""),
        "system_rows": rules.system_rows_from_ticks(systems, ticks),
        "service_rows": service_rows,
        "plan_lines": rules.plan_lines(selection, catalogue.get("planLines") or {}, len(channels), str(defaults.get("closingLine") or "")),
        "fault_intro": "（一）" + intro.format(channels=len(channels)) if intro else "",
        "fault_captions": rules.fault_lines(selection, channels, catalogue.get("faultLines") or {}),
    }
    summary = {"station": station["station"], "total": total, "missing_photos": missing, "output_name": planned_name,
               "systems": document["system_rows"], "services": service_rows, "channels": channels}
    if request.get("dry_run"):
        summary["preview"] = rules.preview(station=station, area=area, out_name=planned_name, selection=selection,
                                            rows=service_rows, total=total, channels=channels, service_channels=service_channels,
                                            systems=systems, unmatched=[], missing_photos=missing)
    return {"summary": summary, "document": document, "photos": [name for name in expected if name not in missing]}


def run(job):
    workspace = Path(__file__).resolve().parent.parent / "workspace"
    root = workspace / "input"
    if job["operation"] == "prepare":
        return prepare(root, job["request"], job["photos"])
    output = workspace / "output" / "plan.docx"
    warnings = render(root, job["document"], job["photos"], output)
    if output.stat().st_size > 8 * 1024 * 1024:
        raise ValueError("Document exceeds the workflow output limit")
    with output.open("rb") as file:
        index = 0
        while chunk := file.read(48 * 1024):
            call("workflow.document-chunk", index=index, base64=base64.b64encode(chunk).decode("ascii"))
            index += 1
    return {"chunks": index, "warnings": warnings}
