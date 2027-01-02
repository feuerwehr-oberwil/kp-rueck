"""The Lagekarte's layers from KP Front: who may read them, and what this server keeps.

KP Front and the Kanton's map service are stood in by a MockTransport; the geometry is invented.
"""

import asyncio
import gzip
import json
import tempfile
from collections.abc import Callable
from pathlib import Path

import httpx
import pytest
from pydantic import ValidationError

from app.config import Settings, settings
from app.services import map_layers

KEY = "k" * 40
URL = "https://front.example.org/api/integrations/map-layers"
PIPES = {
    "type": "FeatureCollection",
    "features": [
        {
            "type": "Feature",
            "properties": {"owner": "not for the map"},
            "geometry": {"type": "LineString", "coordinates": [[7.00000012, 47.0, 300.5], [7.001, 47.001, 301]]},
        },
        {"type": "Feature", "properties": {}, "geometry": None},
    ],
}


def _slice(tiles: dict[tuple[int, int, int], bytes]) -> bytes:
    index = json.dumps({"tiles": [[*at, len(data)] for at, data in tiles.items()]}).encode()
    return len(index).to_bytes(4, "big") + index + b"".join(tiles.values())


def _file(name: str, version: int = 1) -> dict[str, object]:
    return {"dataset_id": name, "version": version, "updated_at": "2026-12-01T00:00:00Z", "size": 1}


class Front:
    """KP Front and the Kanton: what they answer, and what they were asked."""

    def __init__(self) -> None:
        self.away = False
        self.replaced = False
        self.pipes_version = 1
        self.asked: list[str] = []
        self.extra: list[object] = []
        self.hazard = httpx.Response(200, content=b"png", headers={"content-type": "image/png"})

    def answer(self, request: httpx.Request) -> httpx.Response:
        if self.away:
            raise httpx.ConnectError("away", request=request)
        assert request.headers["authorization"] == f"Bearer {KEY}"
        self.asked.append(request.url.path.rpartition("/")[2])
        files = {
            "geo:pipes": json.dumps(PIPES).encode(),
            "geo:schächte+süd": json.dumps(PIPES).encode(),
            "map:base": _slice({(1, 0, 0): b"first", (1, 1, 0): b"second"}),
        }
        if (name := self.asked[-1]) in files:
            if self.replaced:
                return httpx.Response(409)
            return httpx.Response(200, content=files[name])
        layers = [
            {"id": "pipes", "group": "Wasser", "label": "Leitungen", "vectorKind": "line", "nightColor": "#5b9bff"}
            | {"file": _file("geo:pipes", self.pipes_version)},
            {"id": "sewer", "group": "Abwasser", "label": "Schmutz", "autoActivate": ["Elementarereignis"]}
            | {"file": _file("geo:sewer")},
            {"id": "power", "group": "Strom", "label": "Leitungen", "file": _file("geo:power")},
            {"id": "flood", "group": "Gefahren", "label": "Hochwasser", "opacity": 65}
            | {"tiles": ["https://maps.example.org/wms?bbox={bbox-epsg-3857}"]},
        ]
        return httpx.Response(200, json={"layers": [*layers, *self.extra], "maps": [_file("map:base")]})

    def tile(self, request: httpx.Request) -> httpx.Response:
        self.asked.append(str(request.url))
        return self.hazard


@pytest.fixture
def front(tmp_path, monkeypatch):
    stub = Front()

    def client(handler: Callable[[httpx.Request], httpx.Response], **kw):
        return lambda: httpx.AsyncClient(transport=httpx.MockTransport(handler), **kw)

    monkeypatch.setattr(settings, "kp_front_layers_url", URL)
    monkeypatch.setattr(settings, "kp_front_layers_key", KEY)
    monkeypatch.setattr(settings, "map_layers_dir", str(tmp_path / "copies"))
    monkeypatch.setattr(map_layers, "state", map_layers._State())
    monkeypatch.setattr(map_layers, "_front", client(stub.answer, headers={"Authorization": f"Bearer {KEY}"}))
    monkeypatch.setattr(map_layers, "_tile_client", client(stub.tile))
    return stub


@pytest.fixture
async def switched_on(admin_client):
    answer = await admin_client.patch("/api/settings/map.utility_layers", json={"value": "true"})
    assert answer.status_code == 200
    return admin_client


async def test_without_kp_front_there_is_no_layer(editor_client):
    assert (await editor_client.get("/api/map-layers/")).json() == {
        "configured": False,
        "reachable": False,
        "known": False,
        "layers": [],
    }
    assert (await editor_client.get("/api/map-layers/own-map/")).json() == {"base": None, "photo": None}


async def test_pipes_are_off_until_an_admin_switches_them_on(editor_client, front):
    body = (await editor_client.get("/api/map-layers/")).json()
    assert [layer["id"] for layer in body["layers"]] == ["flood"]
    assert (await editor_client.get("/api/map-layers/pipes/data")).status_code == 403
    assert (await editor_client.patch("/api/settings/map.utility_layers", json={"value": "true"})).status_code == 403
    assert "geo:pipes" not in front.asked


async def test_nobody_reads_a_layer_without_a_login(client, front):
    for path in ("", "pipes/data", "flood/tiles/1/0/0"):
        assert (await client.get(f"/api/map-layers/{path}")).status_code == 401
    assert front.asked == []


async def test_lists_the_known_groups_and_says_what_a_storm_switches_on(switched_on, front):
    body = (await switched_on.get("/api/map-layers/")).json()
    assert [(layer["id"], layer["kind"], layer["storm"]) for layer in body["layers"]] == [
        ("pipes", "line", False),
        ("sewer", "point", True),
        ("flood", "raster", True),
    ]
    assert body["layers"][0]["updated_at"].startswith("2026-12-01")


async def test_a_layer_is_fetched_once_with_its_geometry_alone(switched_on, front):
    first = await switched_on.get("/api/map-layers/pipes/data")
    assert first.json()["features"] == [
        {
            "type": "Feature",
            "properties": {},
            "geometry": {"type": "LineString", "coordinates": [[7.0, 47.0], [7.001, 47.001]]},
        }
    ]
    again = await switched_on.get("/api/map-layers/pipes/data", headers={"If-None-Match": first.headers["etag"]})
    assert again.status_code == 304 and front.asked.count("geo:pipes") == 1


async def test_the_old_copy_stands_in_while_kp_front_is_away(switched_on, front):
    await switched_on.get("/api/map-layers/pipes/data")
    front.pipes_version = 2
    await map_layers.refresh()
    front.away = True
    await map_layers.refresh()
    assert (await switched_on.get("/api/map-layers/")).json()["reachable"] is False
    old = await switched_on.get("/api/map-layers/pipes/data")
    assert (old.json()["version"], old.json()["updated_at"]) == (1, "2026-12-01T00:00:00+00:00")
    assert (await switched_on.get("/api/map-layers/sewer/data")).status_code == 502
    # KP Front is back: the newer one is asked for again, though not with every request.
    front.away = False
    assert (await switched_on.get("/api/map-layers/pipes/data")).json()["version"] == 1
    map_layers.state.file_retry.clear()
    assert (await switched_on.get("/api/map-layers/pipes/data")).json()["version"] == 2
    front.away = True
    # A restart without KP Front reads the list from the disk.
    map_layers.state.listed = None
    assert len((await switched_on.get("/api/map-layers/")).json()["layers"]) == 3


async def test_switching_off_deletes_the_copies(switched_on, front):
    await switched_on.get("/api/map-layers/pipes/data")
    await map_layers.fetch_own_maps()
    await switched_on.patch("/api/settings/map.utility_layers", json={"value": "false"})
    assert sorted(path.name for path in map_layers.root().iterdir()) == ["list.json", "map-base-v1.slice"]
    assert (await switched_on.get("/api/map-layers/pipes/data")).status_code == 403


async def test_a_clean_up_leaves_what_this_service_did_not_write(switched_on, front, monkeypatch):
    await switched_on.get("/api/map-layers/pipes/data")
    await map_layers.fetch_own_maps()
    names = ["geo-notes.txt", "map-base.pdf", "backup.json", "list.json.bak"]
    for name in names:
        (map_layers.root() / name).write_text("foreign")
    (map_layers.root() / "geo-pipes-v0.json.gz.part").write_text("half a download")
    monkeypatch.setattr(settings, "kp_front_layers_key", "")
    map_layers.tidy(keep_utility=False)
    assert sorted(path.name for path in map_layers.root().iterdir()) == sorted(names)


@pytest.mark.parametrize("empty", ["", "  "])
def test_an_empty_folder_setting_is_not_the_working_directory(monkeypatch, tmp_path, empty):
    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr(settings, "map_layers_dir", empty)
    assert map_layers.root().resolve() == Path(tempfile.gettempdir()).resolve() / "kp-rueck-map-layers"


async def test_a_file_replaced_since_the_list_makes_the_next_reader_ask_for_a_new_one(switched_on, front):
    await map_layers.refresh()
    front.replaced = True
    assert (await switched_on.get("/api/map-layers/pipes/data")).status_code == 502
    front.replaced, front.pipes_version = False, 2
    await switched_on.get("/api/map-layers/")
    await map_layers.state.refreshing  # started by the reader
    map_layers.state.file_retry.clear()
    assert (await switched_on.get("/api/map-layers/pipes/data")).json()["version"] == 2


async def test_flood_tiles_come_from_the_address_kp_front_names(editor_client, front):
    got = await editor_client.get("/api/map-layers/flood/tiles/1/1/0")
    assert got.content == b"png" and got.headers["content-type"] == "image/png"
    world = "20037508.342789"
    assert front.asked[-1].replace("%2C", ",").endswith(f"bbox=0.000000,0.000000,{world},{world}")
    assert (await editor_client.get("/api/map-layers/flood/tiles/1/2/0")).status_code == 404
    # A WMS says «error» as XML with HTTP 200.
    front.hazard = httpx.Response(200, content=b"<x/>", headers={"content-type": "text/xml"})
    assert (await editor_client.get("/api/map-layers/flood/tiles/1/0/0")).status_code == 502


async def test_the_own_map_is_open_and_read_from_the_disk(client, front):
    assert (await client.get("/api/map-layers/own-map/")).json()["base"] is None
    await map_layers.fetch_own_maps()
    front.away = True
    assert (await client.get("/api/map-layers/own-map/")).json() == {
        "base": {"version": "v1", "bounds": [-180.0, pytest.approx(0.0), 180.0, pytest.approx(85.0511, abs=1e-4)]}
        | {"min_zoom": 1, "max_zoom": 1},
        "photo": None,
    }
    assert (await client.get("/api/map-layers/own-map/base/1/1/0")).content == b"second"
    assert (await client.get("/api/map-layers/own-map/base/2/0/0")).status_code == 404


async def _switch(client: httpx.AsyncClient, on: bool) -> None:
    answer = await client.patch("/api/settings/map.utility_layers", json={"value": str(on).lower()})
    assert answer.status_code == 200


async def test_a_download_that_ends_after_the_switch_went_off_is_neither_kept_nor_sent(switched_on, front, monkeypatch):
    download = map_layers._download

    async def slow(file):
        raw = await download(file)
        await _switch(switched_on, False)
        return raw

    monkeypatch.setattr(map_layers, "_download", slow)
    assert (await switched_on.get("/api/map-layers/pipes/data")).status_code == 403
    assert not list(map_layers.root().glob("geo-*"))


async def test_a_copy_written_as_the_switch_goes_off_is_deleted_again(switched_on, front, monkeypatch):
    copy_of = map_layers.copy_of

    async def late(file, allowed):
        path = await copy_of(file, allowed)
        data = path.read_bytes()
        await _switch(switched_on, False)
        path.write_bytes(data)
        return path

    monkeypatch.setattr(map_layers, "copy_of", late)
    assert (await switched_on.get("/api/map-layers/pipes/data")).status_code == 403
    assert not list(map_layers.root().glob("geo-*"))


async def test_no_connection_is_held_while_another_server_is_asked(switched_on, front, monkeypatch, db_session):
    held: list[bool] = []

    def watch(name):
        wait = getattr(map_layers, name)

        async def watched(*args):
            held.append(db_session.in_transaction())
            return await wait(*args)

        monkeypatch.setattr(map_layers, name, watched)

    for name in ("front_list", "_download", "_fetch_tile"):
        watch(name)
    for path in ("", "pipes/data", "flood/tiles/1/0/0"):
        assert (await switched_on.get(f"/api/map-layers/{path}")).status_code == 200
    assert len(held) >= 5 and not any(held)


async def test_one_entry_kp_front_writes_in_another_way_costs_only_itself(switched_on, front):
    front.extra = [
        {"id": "named", "group": "Abwasser", "label": "Schächte", "file": _file("geo:schächte+süd")},
        {"id": "odd", "group": "Gas", "label": "Gas", "file": _file("geo:../list")},
        {"label": "no id"},
    ]
    listed = (await switched_on.get("/api/map-layers/")).json()["layers"]
    assert [layer["id"] for layer in listed] == ["pipes", "sewer", "flood", "named"]
    assert (await switched_on.get("/api/map-layers/named/data")).status_code == 200
    assert "geo-sch%C3%A4chte%2Bs%C3%BCd-v1.json.gz" in [path.name for path in map_layers.root().iterdir()]


def test_a_long_name_gets_a_file_name_the_disk_can_hold():
    file = map_layers.FrontFile.model_validate(_file("geo:" + "ä" * 200))
    assert len(map_layers._file_name(file)) < 100


async def test_many_who_ask_for_one_tile_share_one_request(front):
    flood = map_layers.FrontLayer(id="flood", group="Gefahren", tiles=["https://maps.example.org/{z}/{x}/{y}"])
    got = await asyncio.gather(*(map_layers.hazard_tile(flood, 1, 0, 0) for _ in range(5)))
    assert set(got) == {(b"png", "image/png")} and len(front.asked) == 1


async def test_a_tile_is_read_only_up_to_the_limit(front):
    sent = 0

    async def endless():
        nonlocal sent
        while True:
            sent += 1
            yield b"x" * 100_000

    front.hazard = httpx.Response(200, content=endless(), headers={"content-type": "image/png"})
    flood = map_layers.FrontLayer(id="flood", group="Gefahren", tiles=["https://maps.example.org/{z}/{x}/{y}"])
    with pytest.raises(map_layers.LayerUnavailableError):
        await map_layers.hazard_tile(flood, 1, 0, 0)
    assert sent <= map_layers.MAX_TILE_BYTES // 100_000 + 1


FILE = map_layers.FrontFile.model_validate(_file("geo:pipes"))


def test_geometry_only_refuses_what_is_no_geojson():
    with pytest.raises(map_layers.LayerUnavailableError):
        map_layers.geometry_only(b"<html>", FILE)
    assert json.loads(gzip.decompress(map_layers.geometry_only(b'{"features":[]}', FILE)))["features"] == []


@pytest.mark.parametrize(
    ("url", "key"), [(URL, ""), ("", KEY), ("http://front.example.org/x", KEY), ("ftp://localhost/x", KEY)]
)
def test_half_a_pair_or_a_plain_http_address_stops_the_boot(url, key):
    with pytest.raises(ValidationError, match="KP_FRONT_LAYERS"):
        Settings(kp_front_layers_url=url, kp_front_layers_key=key)
