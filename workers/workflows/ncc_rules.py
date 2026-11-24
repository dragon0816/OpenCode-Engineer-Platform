# NCC plan content rules from AEP src/capabilities/ncc_plan/rules.py.
# Source: dragon0816/agentic-engineering-platform@861d0c0ca0813073f3944d4aff88818980beff2a
from __future__ import annotations

import re
from collections.abc import Mapping, Sequence
from typing import Any


class JobError(RuntimeError):
    """Something the operator can fix. The message names the cause."""


def normalise_item(name: str) -> str:
    text = re.sub(r"\s+", "", name or "")
    return (text.replace("（", "(").replace("）", ")")
                .replace("：", ":").replace("，", ","))


def price_of(item: str, prices: Sequence[Mapping[str, Any]]) -> int:
    wanted = normalise_item(item)
    for row in prices:
        if normalise_item(str(row.get("item", ""))) == wanted:
            return int(row["unitPrice"])
    known = ", ".join(sorted({str(r.get("item", ""))[:24] for r in prices})[:6])
    raise JobError(
        f"no unit price for {item!r} in the configured price list. "
        f"Known items start with: {known}…"
    )


def service_rows(selection: Sequence[tuple[str, int]],
                 prices: Sequence[Mapping[str, Any]],
                 outcomes: Mapping[str, str],
                 completion_date: str,
                 names: Mapping[str, str] | None = None,
                 ) -> tuple[list[list[str]], int]:
    rows: list[list[str]] = []
    total = 0
    for i, (name, quantity) in enumerate(selection, 1):
        unit = price_of(name, prices)
        amount = unit * quantity
        total += amount
        rows.append([
            str(i), display_name(name, names or {}), str(quantity),
            f"{amount:,}", completion_date,
            outcomes.get(normalise_item(name), ""),
        ])
    rows.append(["", "總計", "", f"{total:,}", "", ""])
    return rows, total


_COUNTY_RE = re.compile(r"^(.+?[縣市])")


def prefer_spelling(text: str, swaps: Mapping[str, str] | None = None) -> str:
    out = text or ""
    for source, target in (swaps or {}).items():
        out = out.replace(source, target)
    return out


def authority_line(location: str, authority: str) -> str:
    auth = (authority or "").strip()
    loc = (location or "").strip()
    if not auth:
        return loc
    if auth.endswith("政府"):
        return auth
    match = _COUNTY_RE.match(loc)
    county = match.group(1) if match else loc
    return f"{county}政府{auth}" if county else auth


def service_area(location: str, area: str) -> str:
    area = (area or "").strip()
    if not area:
        return ""
    match = _COUNTY_RE.match((location or "").strip())
    county = match.group(1) if match else ""
    if not county or area.startswith(county):
        return area
    # 臺 and 台 are the same county spelled two ways; both appear in these files.
    if county.startswith("臺") and area.startswith("台" + county[1:]):
        return area
    return f"{county}{area}"


def display_name(item: str, names: Mapping[str, str]) -> str:
    return names.get(normalise_item(item), item)


def plan_lines(selection: Sequence[tuple[str, int]],
               templates: Mapping[str, str],
               channel_count: int,
               closing: str) -> list[str]:
    marks = "一二三四五六七八九十"
    lines: list[str] = []
    for item, _qty in selection:
        template = templates.get(normalise_item(item))
        if not template:
            # No sentence for this service, so it contributes no paragraph --
            # and must not consume a number either, or the list reads
            # （二）（四） and looks like something was deleted.
            continue
        index = len(lines) + 1
        mark = marks[index] if index < len(marks) else str(index + 1)
        lines.append(f"（{mark}）" + template.format(channels=channel_count))
    if closing:
        mark = marks[len(lines) + 1] if len(lines) + 1 < len(marks) else str(len(lines) + 2)
        lines.append(f"（{mark}）{closing}")
    return lines


def fault_lines(selection: Sequence[tuple[str, int]],
                channels: Sequence[str],
                templates: Mapping[str, str]) -> list[str]:
    for item, _qty in selection:
        template = templates.get(normalise_item(item))
        if template:
            return [template.format(channel=c) for c in channels]
    return []


def preview(*, station: Mapping[str, Any], area: str, out_name: str,
            selection: Sequence[tuple[str, int]],
            rows: Sequence[Sequence[str]], total: int,
            channels: Sequence[str], service_channels: Sequence[str],
            systems: Sequence[Mapping[str, Any]], unmatched: Sequence[str],
            missing_photos: Sequence[str]) -> list[str]:
    population = station.get("population")
    people = f"約{population:,}人" if isinstance(population, int) else "人口數不詳"

    out = [
        "",
        "── 這份文件會長這樣（試跑，還沒寫檔）" + "─" * 26,
        f"  站台      {station.get('station', '')}"
        f"（{station.get('authority', '')} · 建置{station.get('builtYear', '')}年）",
        f"  服務區域  {area or '（未填）'} · {people}",
        f"  檔名      {out_name}",
        "",
        f"  現況說明涵蓋 {len(service_channels)} 個頻道，這次改善 {len(channels)} 個："
        f"{'、'.join(channels)}",
        "",
        f"  改善項目（{len(selection)} 項，總計 {total:,} 元未稅）",
    ]
    for row in rows[:-1]:      # the last row is the total
        out.append(f"    {row[1]:<34}×{row[2]:>3}   {row[3]:>12}")

    matched = len(selection) - len(unmatched)
    out += ["", f"  表一會列這一站的 {len(systems)} 個系統，"
                f"其中 {matched} 個標成待改善，其餘標正常"]

    if unmatched:
        out += [
            "",
            "  【注意】這幾項服務在表一找不到對應的系統：",
            *[f"      {name}" for name in unmatched],
            "    表四會列出它們，表一不會標記 —— 兩張表會對不上。",
            "    多半是這一站的系統清單或選的服務項目不對。",
        ]

    if missing_photos:
        out += ["", f"  照片還缺 {len(missing_photos)} 張：{'、'.join(missing_photos)}"]

    out += [
        "",
        "  還沒寫任何檔案，也沒有動到任何來源文件。",
        "  確認以上內容無誤，拿掉試跑就會真的產出。",
        "─" * 62,
        "",
    ]
    return out


def service_for(entry: Mapping[str, Any], power: str) -> str:
    by_power = entry.get("serviceByPower") or {}
    if by_power:
        key = (power or "").strip().upper()
        service = by_power.get(key)
        if not service:
            raise JobError(
                f"{entry.get('system')} is priced per wattage and this station's "
                f"power is {power!r}, which is not one of "
                f"{', '.join(sorted(by_power))}. Set it in the station's settings."
            )
        return str(service)
    service = str(entry.get("service") or "").strip()
    if not service:
        raise JobError(f"{entry.get('system')} has no service configured")
    return service


def selection_from_ticks(systems: Sequence[Mapping[str, Any]],
                         ticked: Mapping[str, Any],
                         channel_count: int,
                         power: str) -> list[tuple[str, int]]:
    out: list[tuple[str, int]] = []
    for entry in systems:
        field = str(entry.get("field") or "")
        if not field or not ticked.get(field):
            continue
        quantity = channel_count if entry.get("perChannel") else 1
        if quantity < 1:
            raise JobError(
                f"{entry.get('system')} is priced per channel but no channel was "
                "chosen, so there is no quantity to bill")
        out.append((service_for(entry, power), quantity))
    if not out:
        raise JobError(
            "no system was ticked, so there is nothing to improve. Tick the ones "
            "that need work in 表一.")
    return out


def system_rows_from_ticks(systems: Sequence[Mapping[str, Any]],
                           ticked: Mapping[str, Any]) -> list[list[str]]:
    rows: list[list[str]] = []
    for i, entry in enumerate(systems, 1):
        needs_work = bool(ticked.get(str(entry.get("field") or "")))
        rows.append([
            str(i), str(entry.get("system") or ""),
            "□正常■待改善" if needs_work else "■正常□待改善",
        ])
    return rows


_ROC_DATE_RE = re.compile(r"^\s*(\d{2,3})\s*[/\-.年]\s*(\d{1,2})\s*[/\-.月]\s*(\d{1,2})\s*日?\s*$")


def parse_roc_date(text: str) -> tuple[int, int, int] | None:
    match = _ROC_DATE_RE.match(text or "")
    if not match:
        return None
    year, month, day = (int(g) for g in match.groups())
    if not (1 <= month <= 12 and 1 <= day <= 31):
        return None
    return year, month, day


def date_in_words(text: str) -> str:
    parsed = parse_roc_date(text)
    if not parsed:
        return (text or "").strip()
    year, month, day = parsed
    return f"{year}年{month}月{day}日"


def date_in_slashes(text: str) -> str:
    parsed = parse_roc_date(text)
    if not parsed:
        return (text or "").strip()
    year, month, day = parsed
    return f"{year}/{month:02d}/{day:02d}"


def photo_names(channels: Sequence[str]) -> list[str]:
    return ["外觀"] + [str(c).strip() for c in channels if str(c).strip()]


def channel_sentence(channels: Sequence[str], names: Mapping[str, str],
                     programme_count: int) -> str:
    parts = []
    for channel in channels:
        key = str(channel).strip()
        parts.append(f"{key}{names.get(key, '')}")
    joined = "、".join(parts)
    return (f"（一）數位無線電視為民眾提供{joined}，共{len(parts)}頻道"
            f"{programme_count}個數位無線節目的收視。")
