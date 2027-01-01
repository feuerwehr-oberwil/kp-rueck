"""The Lagekarte's layers from KP Front: a copy on this server, so that both apps show the same map.

KP Front answers its list at `KP_FRONT_LAYERS_URL` and a file at `…/files/{dataset_id}`, with the
key as a bearer token (its docs/object-visits.md «Integration API»). Three kinds come from there:

- **Utility layers** (hydrants, pipes, valves, manholes, gas): GeoJSON. Fetched when a board first
  switches the layer on, kept per version. Only the geometry is kept; the cadastre's own
  attributes do not come along. They need the station's `map.utility_layers` and a signed-in user.
- **Flood areas** (`HAZARD_GROUPS`): picture tiles of the Kanton's map service, handed through by
  `hazard_tile`. The address is KP Front's, never the caller's.
- **The offline map**: the station's slice of swisstopo's base map and aerial photo, in KP Front's
  form (`OwnMap`). Public map data, fetched ahead of an outage by background/map_layers.py.

Everything works from the last copy while KP Front is away. A group that is not named here
(electricity, solar) does not reach the map.
"""

import asyncio
import contextlib
import gzip
import json
import math
import os
import re
import tempfile
import time
from collections import OrderedDict, defaultdict
from datetime import datetime
from functools import lru_cache
from pathlib import Path
from typing import Any, Literal

import httpx
from pydantic import BaseModel, Field, ValidationError

from ..config import settings
from ..logging_config import get_logger

logger = get_logger(__name__)

UTILITY_GROUPS = frozenset({"Wasser", "Abwasser", "Gas"})
HAZARD_GROUPS = frozenset({"Gefahren"})

#: How old the list may be before the next reader starts a refresh.
LIST_TTL_SECONDS = 300.0
#: After a failed refresh. Short: KP Front may be back at once.
RETRY_SECONDS = 30.0
LIST_TIMEOUT = httpx.Timeout(10.0)
FILE_TIMEOUT = httpx.Timeout(60.0, connect=10.0)
TILE_TIMEOUT = httpx.Timeout(12.0, connect=5.0)
MAX_FILE_BYTES = 120_000_000
MAX_TILE_BYTES = 2_000_000
#: Hazard tiles kept in memory: one screen is about 40, and 10 to 30 KB each.
MAX_TILES = 600
TILE_TTL_SECONDS = 6 * 3600.0
#: 6 decimals of a degree are 11 cm.
COORDINATE_DIGITS = 6

_DATASET = re.compile(r"(geo|map):[A-Za-z0-9_.-]+")
_LIST_FILE = "list.json"

type MapKind = Literal["base", "photo"]


class FrontFile(BaseModel):
    dataset_id: str
    version: int
    updated_at: datetime
    size: int | None = None


class FrontLayer(BaseModel):
    """One layer as KP Front's «Kartenebenen» holds it."""

    id: str
    group: str | None = None
    label: str | None = None
    tiles: list[str] | None = None
    file: FrontFile | None = None
    vector_kind: str | None = Field(default=None, alias="vectorKind")
    symbol: str | None = None
    color: str | None = None
    night_color: str | None = Field(default=None, alias="nightColor")
    opacity: float | None = None
    maxzoom: float | None = None
    attribution: str | None = None
    auto_activate: list[str] | None = Field(default=None, alias="autoActivate")

    @property
    def utility(self) -> bool:
        return self.group in UTILITY_GROUPS and self.file is not None

    @property
    def hazard(self) -> bool:
        return self.group in HAZARD_GROUPS and bool(self.tiles)


class FrontList(BaseModel):
    layers: list[FrontLayer]
    maps: list[FrontFile] = []


class LayerUnavailableError(Exception):
    """KP Front or the Kanton's map service did not answer, and there is no copy."""


def _front() -> httpx.AsyncClient:
    """The client for KP Front. Tests replace it. No proxy and no redirect: the key goes to the configured address."""
    headers = {"Authorization": f"Bearer {settings.kp_front_layers_key.strip()}"}
    return httpx.AsyncClient(headers=headers, timeout=LIST_TIMEOUT, follow_redirects=False, trust_env=False)


def _tile_client() -> httpx.AsyncClient:
    """The client for the Kanton's map service. Tests replace it."""
    return httpx.AsyncClient(timeout=TILE_TIMEOUT, follow_redirects=False)


@lru_cache(maxsize=1)
def _root_for(configured: str) -> Path:
    for path in (Path(configured), Path(tempfile.gettempdir()) / "kp-rueck-map-layers"):
        try:
            path.mkdir(parents=True, exist_ok=True)
        except OSError:
            continue
        if os.access(path, os.W_OK):
            return path
        logger.warning("Map layers: %s is not writable", path)
    raise LayerUnavailableError("no directory for the copies")


def root() -> Path:
    """Where the copies lie: `MAP_LAYERS_DIR`, or a temporary directory when that cannot be written."""
    return _root_for(settings.map_layers_dir)


def _write(path: Path, data: bytes) -> None:
    temporary = path.with_name(f"{path.name}.part")
    temporary.write_bytes(data)
    temporary.replace(path)


def _file_name(file: FrontFile) -> str:
    suffix = "slice" if file.dataset_id.startswith("map:") else "json.gz"
    return f"{file.dataset_id.replace(':', '-')}-v{file.version}.{suffix}"


class _State:
    """What this process knows: the list, when it was asked for, and one lock per file."""

    def __init__(self) -> None:
        self.listed: FrontList | None = None
        self.next_try = 0.0
        self.reachable = True
        self.refreshing: asyncio.Task[None] | None = None
        self.locks: defaultdict[str, asyncio.Lock] = defaultdict(asyncio.Lock)
        self.tiles: OrderedDict[tuple[str, int, int, int], tuple[float, bytes, str]] = OrderedDict()


state = _State()


async def _refresh_list() -> None:
    """Ask KP Front for the list; on a failure the last one stays."""
    state.next_try = time.monotonic() + RETRY_SECONDS
    try:
        async with _front() as client:
            answer = await client.get(settings.kp_front_layers_url.strip())
        answer.raise_for_status()
        listed = FrontList.model_validate_json(answer.content)
        files = [layer.file for layer in listed.layers if layer.file] + listed.maps
        if any(not _DATASET.fullmatch(file.dataset_id) for file in files):
            raise ValueError("unknown dataset id")
    except (httpx.HTTPError, ValidationError, ValueError) as exc:
        # The type only: the message can carry the address with its query.
        status = exc.response.status_code if isinstance(exc, httpx.HTTPStatusError) else ""
        logger.warning("Map layers: KP Front gave no list (%s %s)", type(exc).__name__, status)
        state.reachable = False
        return
    state.listed, state.reachable = listed, True
    state.next_try = time.monotonic() + LIST_TTL_SECONDS
    with contextlib.suppress(OSError, LayerUnavailableError):
        await asyncio.to_thread(_write, root() / _LIST_FILE, listed.model_dump_json(by_alias=True).encode())


def _stored_list() -> FrontList | None:
    try:
        return FrontList.model_validate_json((root() / _LIST_FILE).read_bytes())
    except (OSError, ValidationError, LayerUnavailableError):
        return None


async def refresh() -> None:
    """Refresh the list once, however many ask."""
    if state.refreshing is None or state.refreshing.done():
        state.refreshing = asyncio.create_task(_refresh_list())
    await asyncio.shield(state.refreshing)


async def front_list() -> FrontList:
    """KP Front's list. Waits for KP Front only when nothing is known yet; else answers what is known
    and refreshes behind the reader."""
    if state.listed is None:
        state.listed = await asyncio.to_thread(_stored_list)
    if state.listed is None and time.monotonic() >= state.next_try:
        await refresh()
    elif time.monotonic() >= state.next_try and (state.refreshing is None or state.refreshing.done()):
        state.refreshing = asyncio.create_task(_refresh_list())
    return state.listed or FrontList(layers=[])


async def find_layer(layer_id: str) -> FrontLayer | None:
    return next((layer for layer in (await front_list()).layers if layer.id == layer_id), None)


async def _download(file: FrontFile) -> bytes:
    """One file from KP Front, whole."""
    url = f"{settings.kp_front_layers_url.strip().rstrip('/')}/files/{file.dataset_id}"
    parts, size = [], 0
    try:
        async with (
            _front() as client,
            client.stream("GET", url, params={"v": file.version}, timeout=FILE_TIMEOUT) as got,
        ):
            got.raise_for_status()
            async for part in got.aiter_bytes():
                size += len(part)
                if size > MAX_FILE_BYTES:
                    raise LayerUnavailableError(f"{file.dataset_id} is too big")
                parts.append(part)
    except httpx.HTTPError as exc:
        raise LayerUnavailableError(f"{file.dataset_id}: {type(exc).__name__}") from exc
    return b"".join(parts)


def _rounded(value: Any) -> Any:
    if isinstance(value, list):
        # A position: two numbers, without the height some cadastres carry.
        if value and isinstance(value[0], (int, float)):
            return [round(number, COORDINATE_DIGITS) for number in value[:2]]
        return [_rounded(part) for part in value]
    return value


def geometry_only(raw: bytes) -> bytes:
    """The GeoJSON with its geometries alone, gzipped: no attribute of the cadastre is copied."""
    try:
        features = json.loads(raw)["features"]
        kept = [
            {
                "type": "Feature",
                "properties": {},
                "geometry": geometry | {"coordinates": _rounded(geometry["coordinates"])},
            }
            for geometry in (feature.get("geometry") for feature in features)
            if geometry and "coordinates" in geometry
        ]
    except (ValueError, KeyError, TypeError, AttributeError) as exc:
        raise LayerUnavailableError("KP Front sent no GeoJSON") from exc
    body = json.dumps({"type": "FeatureCollection", "features": kept}, separators=(",", ":"))
    return gzip.compress(body.encode(), 6)


def _copies_of(file: FrontFile) -> list[Path]:
    """Every stored version of a file, the newest first."""
    stem, _, suffix = _file_name(file).rpartition(f"-v{file.version}.")
    found = (
        (path, re.fullmatch(rf"{re.escape(stem)}-v(\d+)\.{re.escape(suffix)}", path.name)) for path in root().iterdir()
    )
    return [path for path, match in sorted(((p, int(m[1])) for p, m in found if m), key=lambda pair: -pair[1])]


async def copy_of(file: FrontFile) -> Path:
    """This server's copy of a file, fetched when it is not there yet. An older version stands in while
    KP Front is away."""
    path = root() / _file_name(file)
    async with state.locks[file.dataset_id]:
        if path.exists():
            return path
        try:
            raw = await _download(file)
            data = raw if file.dataset_id.startswith("map:") else await asyncio.to_thread(geometry_only, raw)
            await asyncio.to_thread(_write, path, data)
        except (LayerUnavailableError, OSError) as exc:
            logger.warning("Map layers: no copy of %s (%s)", file.dataset_id, exc)
            older = await asyncio.to_thread(_copies_of, file)
            if older:
                return older[0]
            raise LayerUnavailableError(file.dataset_id) from exc
        for old in await asyncio.to_thread(_copies_of, file):
            if old != path:
                old.unlink(missing_ok=True)
        return path


def tidy(*, keep_utility: bool) -> None:
    """Delete the copies nobody may read any more: the utility layers once they are switched off, and
    everything once KP Front is not configured."""
    with contextlib.suppress(LayerUnavailableError):
        for path in root().iterdir():
            if not settings.kp_front_layers_configured or (path.name.startswith("geo-") and not keep_utility):
                path.unlink(missing_ok=True)


# --- the Kanton's map service -------------------------------------------------------------------


def tile_url(template: str, z: int, x: int, y: int) -> str:
    """A tile's address, for a WMS (`{bbox-epsg-3857}`) or a tile service (`{z}/{x}/{y}`)."""
    half = math.pi * 6378137
    size = 2 * half / 2**z
    west, north = x * size - half, half - y * size
    bbox = ",".join(f"{value:.6f}" for value in (west, north - size, west + size, north))
    filled = template.replace("{bbox-epsg-3857}", bbox)
    return filled.replace("{z}", str(z)).replace("{x}", str(x)).replace("{y}", str(y))


async def hazard_tile(layer: FrontLayer, z: int, x: int, y: int) -> tuple[bytes, str]:
    """One picture tile with its media type. An answer that is no picture is a failure: a WMS reports
    its errors as XML with HTTP 200."""
    key = (layer.id, z, x, y)
    known = state.tiles.get(key)
    if known and known[0] > time.monotonic():
        state.tiles.move_to_end(key)
        return known[1], known[2]
    url = tile_url((layer.tiles or [""])[0], z, x, y)
    if not url.startswith("https://"):
        raise LayerUnavailableError(f"{layer.id} has no https address")
    try:
        async with _tile_client() as client:
            answer = await client.get(url)
        answer.raise_for_status()
    except httpx.HTTPError as exc:
        raise LayerUnavailableError(f"{layer.id}: {type(exc).__name__}") from exc
    media_type = answer.headers.get("content-type", "").partition(";")[0].strip()
    if media_type not in ("image/png", "image/jpeg", "image/webp") or len(answer.content) > MAX_TILE_BYTES:
        raise LayerUnavailableError(f"{layer.id} answered no picture")
    state.tiles[key] = (time.monotonic() + TILE_TTL_SECONDS, answer.content, media_type)
    while len(state.tiles) > MAX_TILES:
        state.tiles.popitem(last=False)
    return answer.content, media_type


# --- the offline map ----------------------------------------------------------------------------

_MAP_DATASETS: dict[MapKind, str] = {"base": "map:base", "photo": "map:photo"}


class OwnMap:
    """One stored slice: 4 bytes big-endian length, `{"tiles": [[z, x, y, size], …]}`, then the tiles."""

    def __init__(self, path: Path) -> None:
        self.path = path
        with path.open("rb") as file:
            length = int.from_bytes(file.read(4), "big")
            index = json.loads(file.read(length))["tiles"]
        offset = 4 + length
        self.tiles: dict[tuple[int, int, int], tuple[int, int]] = {}
        for z, x, y, size in index:
            self.tiles[(z, x, y)] = (offset, size)
            offset += size

    def tile(self, z: int, x: int, y: int) -> bytes | None:
        at = self.tiles.get((z, x, y))
        if at is None:
            return None
        with self.path.open("rb") as file:
            file.seek(at[0])
            return file.read(at[1])


@lru_cache(maxsize=4)
def _open_map(path: Path) -> OwnMap:
    return OwnMap(path)


def own_map(kind: MapKind) -> OwnMap | None:
    """The stored slice, or None. Never asks KP Front: its route is open."""
    if not settings.kp_front_layers_configured:
        return None
    try:
        copies = _copies_of(FrontFile(dataset_id=_MAP_DATASETS[kind], version=0, updated_at=datetime.min))
        return _open_map(copies[0]) if copies else None
    except (OSError, ValueError, KeyError, LayerUnavailableError):
        logger.warning("Map layers: the offline map (%s) cannot be read", kind)
        return None


def own_map_version(kind: MapKind) -> str | None:
    found = own_map(kind)
    return None if found is None else found.path.stem.rpartition("-")[2]


async def fetch_own_maps() -> None:
    """Copy the slices KP Front holds. A slice that fails is tried again in the next round."""
    for file in (await front_list()).maps:
        if file.dataset_id in _MAP_DATASETS.values():
            with contextlib.suppress(LayerUnavailableError):
                await copy_of(file)
