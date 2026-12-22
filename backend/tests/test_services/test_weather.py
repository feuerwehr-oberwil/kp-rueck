"""Weather layer: radar conversion, warning selection, staleness and failure isolation.

Fixtures in `weather_fixtures/` are real payloads fetched 08.10.2026, trimmed:
- `rzc262811700vl.001.h5` – MeteoSwiss RZC precipitation radar, 17:00 UTC (CC BY 4.0,
  «Quelle: MeteoSchweiz»). Oberwil was dry; central/eastern Switzerland was not.
- `meteoalarm_switzerland.json` – two entries of the MeteoAlarm CH feed: a yellow «Starker Regen»
  for Luzern-Alpnach and a green (= lifted) update.
- `alertswiss_{de,fr}.json` – the BL fire-danger alert (covers Oberwil), a Uri alert and the
  technical test message.
- `lindas_gauge_2106.json` – LINDAS's answer for BAFU station 2106 (Birs, Münchenstein),
  fetched 04.12.2026 (Open-Use, «Quelle: BAFU»).

Nothing here touches the network: the pollers get an httpx MockTransport.
"""

import io
import json
import logging
import math
import pathlib
from datetime import UTC, datetime, timedelta

import httpx
import numpy as np
import pytest
from PIL import Image

from app.services.weather import gauge, radar, warnings
from app.services.weather.geo import (
    lat_to_mercator_y,
    lon_to_mercator_x,
    point_in_ring,
    wgs84_to_lv95,
)
from app.services.weather.service import (
    ALERTSWISS_JSON,
    GAUGE_STALE_AFTER,
    METEOALARM_ATOM,
    METEOALARM_JSON,
    RADAR_STALE_AFTER,
    WARNINGS_STALE_AFTER,
    WeatherService,
)

FIXTURES = pathlib.Path(__file__).parent / "weather_fixtures"
RZC = FIXTURES / "rzc262811700vl.001.h5"
OBERWIL = (47.514, 7.556)
# Inside the Luzern-Alpnach warning polygon of the MeteoAlarm fixture.
ALPNACH = (46.9907, 8.3158)
FIXTURE_FRAME_TIME = datetime(2026, 10, 8, 17, 0, tzinfo=UTC)


def lv95_to_wgs84(east: float, north: float) -> tuple[float, float]:
    """swisstopo's inverse approximation, LV95 metres in, (lat, lon) degrees out.

    The app only projects WGS84 → LV95; this independent inverse is the tests' oracle for where
    a radar cell must land on the map.
    """
    y = (east - 2600000.0) / 1000000.0
    x = (north - 1200000.0) / 1000000.0
    lam = 2.6779094 + 4.728982 * y + 0.791484 * y * x + 0.1306 * y * x**2 - 0.0436 * y**3
    phi = 16.9023892 + 3.238272 * x - 0.270978 * y**2 - 0.002528 * x**2 - 0.0447 * y**2 * x - 0.0140 * x**3
    return phi * 100.0 / 36.0, lam * 100.0 / 36.0


def _json(name: str) -> dict:
    return json.loads((FIXTURES / name).read_text())


@pytest.fixture(scope="module")
def grid() -> radar.RadarGrid:
    return radar.parse_rzc(RZC.read_bytes())


@pytest.fixture(scope="module")
def frame(grid: radar.RadarGrid) -> radar.RenderedFrame:
    return radar.render_frame(grid)


# --- Projection & conversion -------------------------------------------------------------------


def test_lv95_approximation_round_trips_at_oberwil():
    east, north = wgs84_to_lv95(np.array([OBERWIL[0]]), np.array([OBERWIL[1]]))
    # Research reference: Oberwil BL = LV95 2'608'842 / 1'262'591.
    assert abs(east[0] - 2608842) < 2 and abs(north[0] - 1262591) < 2
    lat, lon = lv95_to_wgs84(float(east[0]), float(north[0]))
    # The inverse formula is swisstopo's «~1 m» one too: 3e-5° is about 2 m.
    assert abs(lat - OBERWIL[0]) < 3e-5 and abs(lon - OBERWIL[1]) < 3e-5


def test_parse_recovers_the_lv95_grid_from_the_files_corners(grid: radar.RadarGrid):
    assert grid.time == FIXTURE_FRAME_TIME
    assert grid.values.shape == (640, 710)
    assert (grid.east0, grid.north0) == (2255000.0, 1480000.0)
    # Every stated corner projects onto the grid's edge, to well under a cell, even 300 km
    # outside Switzerland where the approximation is weakest.
    edges = {
        "UL": (2255000, 1480000),
        "UR": (2965000, 1480000),
        "LL": (2255000, 840000),
        "LR": (2965000, 840000),
    }
    for corner, (lat, lon) in grid.corners.items():
        east, north = wgs84_to_lv95(np.array([lat]), np.array([lon]))
        assert abs(east[0] - edges[corner][0]) < 25, corner
        assert abs(north[0] - edges[corner][1]) < 25, corner


def test_rendered_bounds_are_a_mercator_rectangle_around_the_domain(frame: radar.RenderedFrame, grid):
    (tl, tr, br, bl) = frame.coordinates
    assert tl[1] == tr[1] and bl[1] == br[1]  # north and south edges are parallels
    assert tl[0] == bl[0] and tr[0] == br[0]  # west and east edges are meridians
    lats = [c[0] for c in grid.corners.values()]
    lons = [c[1] for c in grid.corners.values()]
    assert tl[0] <= min(lons) and tr[0] >= max(lons)
    assert tl[1] >= max(lats) and bl[1] <= min(lats)
    # …and only just: no more than one output pixel of slack on any side.
    assert tr[0] - max(lons) < 0.02 and min(lats) - bl[1] < 0.02


def _pixel_of(frame: radar.RenderedFrame, size: tuple[int, int], lat: float, lon: float) -> tuple[int, int]:
    (west, north), (east, _), (_, south), _ = frame.coordinates
    width, height = size
    x = (lon_to_mercator_x(lon) - lon_to_mercator_x(west)) / (lon_to_mercator_x(east) - lon_to_mercator_x(west))
    y = (lat_to_mercator_y(north) - lat_to_mercator_y(lat)) / (lat_to_mercator_y(north) - lat_to_mercator_y(south))
    return math.floor(x * width), math.floor(y * height)


def test_each_radar_cell_lands_where_it_is_on_the_map(grid: radar.RadarGrid, frame: radar.RenderedFrame):
    """End to end: take wet LV95 cells, find their centre's lat/lon independently, and check the
    PNG pixel there has that cell's colour class. A projection or orientation error (flipped
    rows, a 4-corner shortcut) fails this by kilometres."""
    image = Image.open(io.BytesIO(frame.png))
    assert image.mode == "P"
    pixels = np.asarray(image)
    thresholds = np.array([step for step, _, _ in radar.PRECIP_RAMP])
    rows, cols = np.nonzero(np.nan_to_num(grid.values) >= 2.0)
    rng = np.random.default_rng(7)
    picks = rng.choice(len(rows), size=300, replace=False)
    hits = 0
    for i in picks:
        row, col = int(rows[i]), int(cols[i])
        lat, lon = lv95_to_wgs84(grid.east0 + (col + 0.5) * grid.xscale, grid.north0 - (row + 0.5) * grid.yscale)
        x, y = _pixel_of(frame, image.size, lat, lon)
        expected = int(np.digitize(grid.values[row, col], thresholds))
        hits += int(pixels[y, x] == expected)
    assert hits / len(picks) > 0.97


def test_dry_and_no_data_are_transparent(grid: radar.RadarGrid, frame: radar.RenderedFrame):
    image = Image.open(io.BytesIO(frame.png)).convert("RGBA")
    east, north = wgs84_to_lv95(np.array([OBERWIL[0]]), np.array([OBERWIL[1]]))
    row, col = int((grid.north0 - north[0]) // grid.yscale), int((east[0] - grid.east0) // grid.xscale)
    assert grid.values[row, col] == 0.0  # Oberwil is dry at 17:00
    x, y = _pixel_of(frame, image.size, *OBERWIL)
    assert image.getpixel((x, y))[3] == 0
    # Outside the radar domain altogether (the Bay of Biscay corner of the output rectangle).
    assert image.getpixel((0, image.size[1] - 1))[3] == 0
    # …and a heavy-rain cell is opaque-ish.
    rows, cols = np.nonzero(np.nan_to_num(grid.values) >= 10.0)
    lat, lon = lv95_to_wgs84(grid.east0 + (cols[0] + 0.5) * 1000, grid.north0 - (rows[0] + 0.5) * 1000)
    assert image.getpixel(_pixel_of(frame, image.size, lat, lon))[3] > 200


def test_parse_rejects_what_is_not_a_radar_file():
    with pytest.raises(ValueError):
        radar.parse_rzc(b"<html>503</html>")


def _item(*names: str, updated: str = "2026-10-08T17:01:00Z") -> dict[str, object]:
    """A day's STAC item as MeteoSwiss publishes it, listing these asset files."""
    base = f"{radar.SOURCE_BASE_URL}/20261008-ch"
    return {"id": "20261008-ch", "assets": {n: {"href": f"{base}/{n}", "updated": updated} for n in names}}


def test_frame_hrefs_reads_the_files_whatever_their_letter():
    item = _item("rzc262811700vl.001.h5", "rzc262811705rl.001.h5", "cpc2628117009_00060.001.h5")
    assert radar.frame_hrefs(item) == {
        "202610081700": f"{radar.SOURCE_BASE_URL}/20261008-ch/rzc262811700vl.001.h5",
        "202610081705": f"{radar.SOURCE_BASE_URL}/20261008-ch/rzc262811705rl.001.h5",
    }
    # Day of year is UTC: 23:55 UTC on 31.12. is day 365 of the old year.
    assert set(radar.frame_hrefs(_item("rzc263652355pl.001.h5"))) == {"202612312355"}
    with pytest.raises(ValueError):
        radar.frame_hrefs({"code": 404})


def test_frame_hrefs_takes_the_later_upload_and_only_meteoswiss_urls():
    item = _item("rzc262811700nl.001.h5", updated="2026-10-08T17:01:00Z")
    item["assets"] |= _item("rzc262811700vl.001.h5", updated="2026-10-08T17:02:30Z")["assets"]
    assert radar.frame_hrefs(item)["202610081700"].endswith("/rzc262811700vl.001.h5")
    foreign = {"assets": {"rzc262811700rl.001.h5": {"href": "https://evil.example/rzc.h5"}}}
    assert radar.frame_hrefs(foreign) == {}


def _published(*names: str) -> dict[str, httpx.Response | Exception]:
    """Routes for a MeteoSwiss that lists these files on 08.10. and serves the fixture for each."""
    routes: dict[str, httpx.Response | Exception] = {
        radar.day_item_url(FIXTURE_FRAME_TIME.date()): httpx.Response(200, json=_item(*names)),
    }
    for name in names:
        routes[f"{radar.SOURCE_BASE_URL}/20261008-ch/{name}"] = httpx.Response(200, content=RZC.read_bytes())
    return routes


# --- Warnings ------------------------------------------------------------------------------------

NOW = datetime(2026, 10, 8, 17, 30, tzinfo=UTC)


def test_meteoalarm_drops_green_lifted_updates_and_keeps_text_verbatim():
    payload = _json("meteoalarm_switzerland.json")
    candidates = warnings.meteoalarm_candidates(payload)
    assert len(candidates) == 1  # the «1; green» update is not a warning
    (warning,) = candidates
    assert warning["level"] == 2 and warning["color"] == "yellow" and warning["kind"] == "rain"
    de = next(i for i in payload["warnings"][0]["alert"]["info"] if i["language"] == "de")
    assert warning["texts"]["de"] == {
        "event": de["event"],
        "headline": de["headline"],
        "description": de["description"],
        "instructions": [de["instruction"]],
    }
    assert set(warning["texts"]) == {"de", "fr", "it", "en"}


def test_warning_filter_by_region():
    meteo = warnings.meteoalarm_candidates(_json("meteoalarm_switzerland.json"))
    swiss = warnings.alertswiss_candidates({"de": _json("alertswiss_de.json"), "fr": _json("alertswiss_fr.json")})
    # Alpnach lies in the yellow-rain region; Oberwil does not.
    (at_alpnach,) = warnings.select(meteo, *ALPNACH, NOW)
    assert at_alpnach["region"] == "Luzern-Alpnach"
    assert "areas" not in at_alpnach  # polygons stay on the server
    assert warnings.select(meteo, *OBERWIL, NOW) == []
    # Oberwil gets the BL fire-danger alert – not Uri's, and never the technical test message.
    (at_oberwil,) = warnings.select(swiss, *OBERWIL, NOW)
    assert at_oberwil["region"] == "Ganzer Kanton Basel-Landschaft"
    assert at_oberwil["sender"] == "Kanton Basel-Landschaft"
    assert set(at_oberwil["texts"]) == {"de", "fr"}
    assert at_oberwil["expires"] is None  # «bis auf Widerruf»
    assert not any("TEST" in c["id"] for c in swiss)


def test_expired_warnings_are_not_shown():
    meteo = warnings.meteoalarm_candidates(_json("meteoalarm_switzerland.json"))
    after = datetime(2026, 10, 9, 6, 0, tzinfo=UTC)  # the fixture's `expires`
    assert warnings.select(meteo, *ALPNACH, after) == []


def test_point_in_ring_handles_concave_rings():
    # A «C» opening east: the notch is outside.
    ring = [(0, 0), (0, 3), (1, 3), (1, 1), (2, 1), (2, 3), (3, 3), (3, 0)]
    assert point_in_ring(0.5, 2, ring)
    assert not point_in_ring(1.5, 2, ring)


# --- Pollers: isolation & staleness ---------------------------------------------------------------


def _router(routes: dict[str, httpx.Response | Exception], default: int = 404):
    def handler(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        for prefix, answer in routes.items():
            if url.startswith(prefix):
                if isinstance(answer, Exception):
                    raise answer
                return answer
        return httpx.Response(default)

    return httpx.AsyncClient(transport=httpx.MockTransport(handler))


def _warning_routes(meteo_status: int = 200, swiss_status: int = 200) -> dict:
    return {
        METEOALARM_ATOM: httpx.Response(meteo_status, content=b"<feed/>"),
        METEOALARM_JSON: httpx.Response(meteo_status, json=_json("meteoalarm_switzerland.json")),
        ALERTSWISS_JSON.format(lang="de"): httpx.Response(swiss_status, json=_json("alertswiss_de.json")),
        ALERTSWISS_JSON.format(lang="fr"): httpx.Response(swiss_status, json=_json("alertswiss_fr.json")),
    }


async def test_radar_poll_fetches_published_frames_and_skips_missing_ones():
    service = WeatherService()
    now = FIXTURE_FRAME_TIME + timedelta(minutes=6)  # 17:06 → slots 17:05 (not yet there) … 16:10
    async with _router(_published("rzc262811700rl.001.h5")) as c:
        await service.poll_radar(client=c, now=now)
    snapshot = service.snapshot(now)
    assert [f["key"] for f in snapshot["radar"]["frames"]] == ["202610081700"]
    assert snapshot["radar"]["status"]["last_error"] is None
    assert snapshot["radar"]["stale"] is False
    assert service.frame_png("202610081700").startswith(b"\x89PNG")
    # Slots older than the give-up window that 404'd are not asked for again.
    assert radar.frame_key(FIXTURE_FRAME_TIME - timedelta(minutes=30)) in service.state.radar_given_up
    assert radar.frame_key(FIXTURE_FRAME_TIME + timedelta(minutes=5)) not in service.state.radar_given_up


async def test_radar_failure_keeps_last_frames_and_marks_them_stale_later():
    service = WeatherService()
    now = FIXTURE_FRAME_TIME + timedelta(minutes=2)
    async with _router(_published("rzc262811700rl.001.h5")) as c:
        await service.poll_radar(client=c, now=now)
    later = FIXTURE_FRAME_TIME + RADAR_STALE_AFTER + timedelta(minutes=1)
    async with _router({"https://": httpx.ConnectError("down")}) as c:
        await service.poll_radar(client=c, now=later)  # must not raise
    snapshot = service.snapshot(later)
    assert snapshot["radar"]["status"]["last_error"] == "nicht erreichbar"
    assert snapshot["radar"]["data_time"] == FIXTURE_FRAME_TIME.isoformat()
    assert len(snapshot["radar"]["frames"]) == 1  # last-known data kept…
    assert snapshot["radar"]["stale"] is True  # …but never passed off as current


async def test_one_failing_source_never_empties_another():
    service = WeatherService()
    # Radar down entirely, MeteoAlarm answering 500, Alertswiss fine.
    async with _router({"https://data.geo.admin.ch": httpx.Response(500), **_warning_routes(meteo_status=500)}) as c:
        await service.poll_radar(client=c, now=NOW)
        await service.poll_warnings(OBERWIL, client=c, now=NOW)
    snapshot = service.snapshot(NOW)
    assert snapshot["radar"]["status"]["last_error"] == "HTTP 500"
    assert snapshot["warnings"]["sources"]["meteoswiss"]["last_error"] == "HTTP 500"
    assert snapshot["warnings"]["sources"]["alertswiss"]["last_error"] is None
    assert [w["source"] for w in snapshot["warnings"]["items"]] == ["alertswiss"]


async def test_last_known_warnings_survive_a_failed_round_and_go_stale():
    service = WeatherService()
    async with _router(_warning_routes()) as c:
        await service.poll_warnings(ALPNACH, client=c, now=NOW)
    assert [w["source"] for w in service.snapshot(NOW)["warnings"]["items"]] == ["meteoswiss"]

    later = NOW + WARNINGS_STALE_AFTER + timedelta(minutes=1)
    async with _router({"https://": httpx.ReadTimeout("slow")}) as c:
        await service.poll_warnings(ALPNACH, client=c, now=later)
    snapshot = service.snapshot(later)
    meteo = snapshot["warnings"]["sources"]["meteoswiss"]
    assert meteo["last_error"] == "Zeitüberschreitung" and meteo["stale"] is True
    (item,) = snapshot["warnings"]["items"]
    assert item["fetched_at"] == NOW.isoformat()  # the board labels it «Stand …»


async def test_unchanged_atom_feed_skips_the_big_json():
    service = WeatherService()
    calls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(str(request.url))
        return _warning_routes()[next(p for p in _warning_routes() if str(request.url).startswith(p))]

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as c:
        await service.poll_warnings(OBERWIL, client=c, now=NOW)
        await service.poll_warnings(OBERWIL, client=c, now=NOW + timedelta(minutes=10))
    assert calls.count(METEOALARM_JSON) == 1
    assert calls.count(METEOALARM_ATOM) == 2


async def test_no_station_means_no_warnings_but_radar_still_works():
    service = WeatherService()
    async with _router(_warning_routes()) as c:
        await service.poll_warnings(None, client=c, now=NOW)
    snapshot = service.snapshot(NOW)
    assert snapshot["station_configured"] is False
    assert snapshot["warnings"]["items"] == []


async def test_a_warning_that_expires_between_rounds_disappears_at_once():
    service = WeatherService()
    async with _router(_warning_routes()) as c:
        await service.poll_warnings(ALPNACH, client=c, now=NOW)
    assert service.snapshot(datetime(2026, 10, 9, 6, 1, tzinfo=UTC))["warnings"]["items"] == []


def test_nothing_is_scheduled_when_the_deployment_switched_weather_off(monkeypatch):
    from apscheduler.schedulers.asyncio import AsyncIOScheduler

    from app.background import weather as weather_scheduler
    from app.config import settings

    monkeypatch.setattr(settings, "weather_enabled", False)
    scheduler = AsyncIOScheduler()
    weather_scheduler.schedule(scheduler)
    assert scheduler.get_jobs() == []


def test_snapshot_orders_frames_by_time_whatever_the_insertion_order(frame: radar.RenderedFrame):
    """A poll inserts newest-first; a snapshot taken mid-poll must still call the newest newest."""
    service = WeatherService()
    older = radar.RenderedFrame(
        time=frame.time - timedelta(minutes=5),
        png=frame.png,
        coordinates=frame.coordinates,
        wet_fraction=frame.wet_fraction,
    )
    service.state.frames[frame.key] = frame
    service.state.frames[older.key] = older
    snapshot = service.snapshot(frame.time + timedelta(minutes=3))
    assert [f["key"] for f in snapshot["radar"]["frames"]] == [older.key, frame.key]
    assert snapshot["radar"]["data_time"] == frame.time.isoformat()


def test_alertswiss_circle_only_areas_are_matched_by_distance():
    """Uri's «Bristenstrasse» notice (live 09.10.2026) is a 267 m circle with no polygon."""
    swiss = warnings.alertswiss_candidates({"de": _json("alertswiss_de.json"), "fr": _json("alertswiss_fr.json")})
    bristen = next(c for c in swiss if c["id"] == "alertswiss:POA-1368907708-2")
    ((lat, lon, radius),) = bristen["areas"][0]["circles"]
    assert (lat, lon) == (46.7697, 8.67591) and abs(radius - 266.6) < 0.1
    (inside,) = warnings.select([bristen], 46.7697 + 0.001, 8.67591, NOW)  # ~110 m north
    assert inside["region"] == "Bristenstrasse"
    assert warnings.select([bristen], 46.7697 + 0.004, 8.67591, NOW) == []  # ~450 m north
    assert warnings.select(swiss, *OBERWIL, NOW)[0]["sender"] == "Kanton Basel-Landschaft"


async def test_a_dead_feed_warns_once_and_says_when_it_is_back(caplog):
    service = WeatherService()
    caplog.set_level(logging.INFO, logger="app.services.weather.service")
    async with _router({"https://": httpx.ConnectError("down")}) as c:
        for minutes in (0, 5, 10):
            await service.poll_radar(client=c, now=NOW + timedelta(minutes=minutes))
    warnings_logged = [r for r in caplog.records if r.levelno == logging.WARNING]
    assert len(warnings_logged) == 1
    caplog.clear()
    now = FIXTURE_FRAME_TIME + timedelta(minutes=2)
    async with _router(_published("rzc262811700rl.001.h5")) as c:
        await service.poll_radar(client=c, now=now)
    assert any("recovered" in r.getMessage() for r in caplog.records)


# --- River gauge (BAFU via LINDAS, block 35 B) --------------------------------------------------

GAUGE_TIME = datetime(2026, 12, 4, 22, 10, tzinfo=UTC)  # the fixture's 23:10+01:00


def _gauge_answer(time: datetime, level: float) -> httpx.Response:
    payload = _json("lindas_gauge_2106.json")
    row = payload["results"]["bindings"][0]
    row["time"]["value"] = time.isoformat()
    row["level"]["value"] = str(level)
    return httpx.Response(200, json=payload)


async def test_gauge_reads_the_station_and_derives_the_trend_from_its_own_readings():
    service = WeatherService()
    earlier = GAUGE_TIME - timedelta(hours=1)
    async with _router({gauge.LINDAS_QUERY_URL: _gauge_answer(earlier, 267.200)}) as c:
        await service.poll_gauge("2106", client=c, now=earlier + timedelta(minutes=8))
    first = service.snapshot(earlier + timedelta(minutes=8))["gauge"]
    # One reading: no trend yet – LINDAS publishes only the latest value.
    assert (first["water"], first["level_m"], first["trend_cm_per_h"]) == ("Birs", 267.2, None)
    assert (first["latitude"], first["longitude"]) == pytest.approx((47.5183, 7.6188), abs=1e-4)

    async with _router({gauge.LINDAS_QUERY_URL: _gauge_answer(GAUGE_TIME, 267.345)}) as c:
        await service.poll_gauge("2106", client=c, now=GAUGE_TIME + timedelta(minutes=8))
    snapshot = service.snapshot(GAUGE_TIME + timedelta(minutes=8))["gauge"]
    assert snapshot["trend_cm_per_h"] == 14.5
    assert snapshot["stale"] is False
    assert snapshot["source_url"].endswith("/2106")
    # Two missed rounds later the same reading is old, not current.
    assert service.snapshot(GAUGE_TIME + GAUGE_STALE_AFTER + timedelta(minutes=1))["gauge"]["stale"] is True


async def test_gauge_is_off_until_configured_and_forgets_a_replaced_station():
    service = WeatherService()
    assert service.snapshot(NOW)["gauge"] is None
    async with _router({gauge.LINDAS_QUERY_URL: _gauge_answer(GAUGE_TIME, 267.345)}) as c:
        await service.poll_gauge("2106", client=c, now=GAUGE_TIME)
    unknown = httpx.Response(200, json={"head": {"vars": []}, "results": {"bindings": []}})
    async with _router({gauge.LINDAS_QUERY_URL: unknown}) as c:
        await service.poll_gauge("9999", client=c, now=GAUGE_TIME)
    snapshot = service.snapshot(GAUGE_TIME)["gauge"]
    assert (snapshot["station_id"], snapshot["level_m"]) == ("9999", None)
    assert snapshot["status"]["last_error"] == "Station unbekannt"
    await service.poll_gauge(None, now=GAUGE_TIME)
    assert service.snapshot(GAUGE_TIME)["gauge"] is None


async def test_a_gauge_time_without_offset_is_a_failed_poll_not_a_broken_snapshot():
    service = WeatherService()
    async with _router({gauge.LINDAS_QUERY_URL: _gauge_answer(GAUGE_TIME, 267.345)}) as c:
        await service.poll_gauge("2106", client=c, now=GAUGE_TIME)
    async with _router({gauge.LINDAS_QUERY_URL: _gauge_answer(GAUGE_TIME.replace(tzinfo=None), 267.5)}) as c:
        await service.poll_gauge("2106", client=c, now=GAUGE_TIME + timedelta(minutes=10))
    # The whole snapshot (radar, warnings) still answers; the gauge keeps its last good reading.
    snapshot = service.snapshot(GAUGE_TIME + timedelta(minutes=10))["gauge"]
    assert snapshot["level_m"] == 267.345
    assert snapshot["status"]["last_error"]


def test_gauge_query_takes_only_a_station_number():
    assert "station/2106>" in gauge.station_query("2106")
    with pytest.raises(ValueError):
        gauge.station_query("2106> } DROP")
