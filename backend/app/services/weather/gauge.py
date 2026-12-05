"""One river gauge for the Wetter panel: BAFU's current hydrological data via LINDAS.

Block 35 B (owner pick 04.12.2026). The source, checked 04.12.2026:

- BAFU publishes the raw readings of its automatic stations on the federal Linked Data
  Service LINDAS, SPARQL at ``https://lindas.admin.ch/query``, graph
  ``https://lindas.admin.ch/foen/hydro``. No key, updated every 10 minutes
  (hydrodaten.admin.ch «Aktuelle hydrologische Daten beziehen»).
- Licence: the dataset declares ``TermsOfUse/Open-Use`` («Freie Nutzung», reference not
  required). We name BAFU anyway, as the radar names MeteoSchweiz.
- Only the LATEST reading per station is published – no history. The trend is therefore
  ours: every poll keeps its reading, and the trend compares the newest with the one about an
  hour older. After a restart there is no trend until enough readings have come in.

One station, set in Einstellungen (``weather_gauge_station``, the BAFU number, e.g. 2106 =
Birs, Münchenstein). Empty = off: nothing is fetched and the panel shows no block.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any

LINDAS_QUERY_URL = "https://lindas.admin.ch/query"
HYDRODATEN_STATION_URL = "https://www.hydrodaten.admin.ch/de/seen-und-fluesse/stationen-und-daten/{station}"

#: A BAFU station number. Anything else is refused before it gets near a query.
STATION_ID = re.compile(r"\d{3,6}")

#: The trend compares the newest reading with one this far back, within the window below.
TREND_SPAN = timedelta(hours=1)
#: Readings older than the newest by less than the first or more than the second are not used.
TREND_WINDOW = (timedelta(minutes=30), timedelta(minutes=90))
#: How long a reading is kept for the trend.
KEEP_READINGS = timedelta(hours=2)

_QUERY = """
PREFIX schema: <http://schema.org/>
PREFIX geo: <http://www.opengis.net/ont/geosparql#>
PREFIX dim: <https://environment.ld.admin.ch/foen/hydro/dimension/>
SELECT ?name ?water ?wkt ?time ?level WHERE {{
  GRAPH <https://lindas.admin.ch/foen/hydro> {{
    BIND(<https://environment.ld.admin.ch/foen/hydro/station/{station}> AS ?st)
    ?st schema:name ?name .
    OPTIONAL {{ ?st schema:containedInPlace/schema:name ?water }}
    OPTIONAL {{ ?st geo:hasGeometry/geo:asWKT ?wkt }}
    OPTIONAL {{ ?obs dim:station ?st ; dim:measurementTime ?time ; dim:waterLevel ?level . }}
  }}
}} LIMIT 1
"""

_POINT = re.compile(r"POINT\s*\(\s*(-?[\d.]+)\s+(-?[\d.]+)\s*\)")


@dataclass(frozen=True)
class Reading:
    """The station as LINDAS describes it, with its latest water level (m ü. M.)."""

    name: str
    water: str | None
    latitude: float | None
    longitude: float | None
    measured_at: datetime | None
    level_m: float | None


def station_query(station: str) -> str:
    """The SPARQL for one station. Raises ValueError for anything that is not a station number."""
    if not STATION_ID.fullmatch(station):
        raise ValueError(f"not a BAFU station number: {station!r}")
    return _QUERY.format(station=station)


def parse_reading(payload: dict[str, Any]) -> Reading | None:
    """The first binding of a SPARQL JSON answer; None when the station is unknown.

    Raises ValueError for a time without an offset: compared with our aware clock it would
    break the whole weather snapshot, so the poll records it as a failure instead."""
    bindings = payload.get("results", {}).get("bindings", [])
    if not bindings:
        return None
    row: dict[str, str] = {
        key: str(value["value"]) for key, value in bindings[0].items() if isinstance(value, dict) and "value" in value
    }
    latitude = longitude = None
    point = _POINT.search(row.get("wkt", ""))
    if point:
        longitude, latitude = float(point.group(1)), float(point.group(2))
    time, level = row.get("time"), row.get("level")
    measured_at = datetime.fromisoformat(time) if time else None
    if measured_at is not None and measured_at.utcoffset() is None:
        raise ValueError(f"gauge time without offset: {time!r}")
    return Reading(
        name=row.get("name", ""),
        water=row.get("water") or None,
        latitude=latitude,
        longitude=longitude,
        measured_at=measured_at,
        level_m=float(level) if level else None,
    )


def trend_cm_per_hour(history: dict[datetime, float]) -> float | None:
    """Change of the level in cm per hour: the newest reading against the one nearest to an hour
    before it (30–90 min back). None while no such reading exists."""
    if not history:
        return None
    newest = max(history)
    low, high = TREND_WINDOW
    older = [t for t in history if low <= newest - t <= high]
    if not older:
        return None
    then = min(older, key=lambda t: abs((newest - t) - TREND_SPAN))
    hours = (newest - then).total_seconds() / 3600
    return round((history[newest] - history[then]) * 100 / hours, 1)
