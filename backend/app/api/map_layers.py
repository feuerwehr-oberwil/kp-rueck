"""The Lagekarte's layers from KP Front (services/map_layers.py).

`GET /map-layers/` and the layers need a signed-in user: no link of a wall display, a Reko form or
a phone opens them. The utility layers also need the station's switch `map.utility_layers`.

`GET /map-layers/own-map/…` is open, like the radar: public swisstopo tiles, read from this
server's disk – an anonymous caller cannot make the backend fetch anything.
"""

import asyncio
import gzip
from datetime import datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Header, HTTPException, Path, Response, status
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from ..auth.dependencies import CurrentUser
from ..config import settings
from ..database import get_db
from ..services import map_layers
from ..services.map_layers import FrontLayer, LayersSwitchedOffError, LayerUnavailableError, MapKind
from ..services.settings import MAP_UTILITY_LAYERS, read
from ..utils.answers import refusals

router = APIRouter(prefix="/map-layers", tags=["map"])

NO_LAYER = "The layer does not exist."
UNAVAILABLE = "The source does not answer and there is no copy."


class MapLayerOut(BaseModel):
    id: str
    group: str
    label: str
    kind: Literal["point", "line", "raster"]
    #: The cadastre's own sign (KP Front's symbol name) for points.
    symbol: str | None
    color: str | None
    night_color: str | None
    opacity: float | None
    max_zoom: float | None
    attribution: str | None
    #: KP Front opens it by itself in an Elementarereignis. The Lagekarte does not: it only says so.
    storm: bool
    #: The copy's version and its date, for the utility layers.
    version: int | None
    updated_at: datetime | None


class MapLayersOut(BaseModel):
    #: KP Front is configured. False: no layer of it exists.
    configured: bool
    #: KP Front answered the last time. False: the layers come from the copy.
    reachable: bool
    #: A list is here, from KP Front or from the copy. False: nobody knows which flood maps there are.
    known: bool
    #: The station's switch for pipes and hydrants.
    layers: list[MapLayerOut]


class OwnMapCopyOut(BaseModel):
    version: str
    #: West, south, east, north: outside it the copy has no tiles.
    bounds: tuple[float, float, float, float]
    #: The zooms it has tiles for.
    min_zoom: int
    max_zoom: int


class OwnMapOut(BaseModel):
    """This server's own copies of the swisstopo map; None without one."""

    base: OwnMapCopyOut | None
    photo: OwnMapCopyOut | None


async def _release(db: AsyncSession) -> None:
    """Give the request's connection back before a wait for KP Front or the Kanton: one map asks for
    dozens of tiles at once, and the pool has 30."""
    await db.commit()  # nothing is written here; the next read takes a connection again


SWITCHED_OFF = HTTPException(status_code=403, detail="Leitungen und Hydranten sind ausgeschaltet.")


def _out(layer: FrontLayer) -> MapLayerOut:
    file = layer.file if layer.utility else None
    storm = layer.hazard or any(kind.lower() == "elementarereignis" for kind in layer.auto_activate or [])
    return MapLayerOut(
        id=layer.id,
        group=layer.group or "",
        label=layer.label or layer.id,
        kind="raster" if layer.hazard else "line" if layer.vector_kind == "line" else "point",
        symbol=layer.symbol,
        color=layer.color,
        night_color=layer.night_color,
        opacity=layer.opacity,
        max_zoom=layer.maxzoom,
        attribution=layer.attribution,
        storm=storm,
        version=file.version if file else None,
        updated_at=file.updated_at if file else None,
    )


@router.get("/", response_model=MapLayersOut)
async def list_map_layers(current_user: CurrentUser, db: Annotated[AsyncSession, Depends(get_db)]) -> MapLayersOut:
    """The layers this board may show, in KP Front's order. Pipes and hydrants are missing while the station's
    switch is off."""
    if not settings.kp_front_layers_configured:
        return MapLayersOut(configured=False, reachable=False, known=False, layers=[])
    utility = await read(db, MAP_UTILITY_LAYERS)
    await _release(db)
    listed = await map_layers.front_list()
    return MapLayersOut(
        configured=True,
        reachable=map_layers.state.reachable,
        known=map_layers.state.listed is not None,
        layers=[_out(layer) for layer in listed.layers if layer.hazard or (utility and layer.utility)],
    )


async def _listed(layer_id: str) -> FrontLayer:
    layer = await map_layers.find_layer(layer_id) if settings.kp_front_layers_configured else None
    if layer is None:
        raise HTTPException(status_code=404, detail="Kartenebene nicht gefunden")
    return layer


#: The stored file goes out as it is, so the contract is written here, not read from a model.
_GEOJSON = {
    "type": "object",
    "required": ["type", "version", "updated_at", "features"],
    "properties": {
        "type": {"type": "string", "enum": ["FeatureCollection"]},
        "version": {
            "type": "integer",
            "description": "The copy's own version; older than the list's while KP Front is away.",
        },
        "updated_at": {"type": "string", "format": "date-time"},
        "features": {"type": "array", "items": {"type": "object", "additionalProperties": True}},
    },
}


@router.get(
    "/{layer_id}/data",
    response_class=Response,
    responses=refusals({403: "The station's switch is off.", 404: NO_LAYER, 502: UNAVAILABLE})
    | {
        200: {"content": {"application/json": {"schema": _GEOJSON}}},
        304: {"description": "The browser's copy is current."},
    },
)
async def get_map_layer_data(
    layer_id: str,
    current_user: CurrentUser,
    db: Annotated[AsyncSession, Depends(get_db)],
    if_none_match: Annotated[str | None, Header()] = None,
    accept_encoding: Annotated[str, Header()] = "",
) -> Response:
    """One utility layer as GeoJSON, geometry only. The first reader of a version waits for KP Front."""

    async def allowed() -> bool:
        on = await read(db, MAP_UTILITY_LAYERS)
        await _release(db)
        return on

    if not await allowed():
        raise SWITCHED_OFF
    layer = await _listed(layer_id)
    if not layer.utility or layer.file is None:
        raise HTTPException(status_code=404, detail="Kartenebene nicht gefunden")
    try:
        path = await map_layers.copy_of(layer.file, allowed)
        body = await asyncio.to_thread(path.read_bytes)
    except LayersSwitchedOffError as exc:
        raise SWITCHED_OFF from exc
    except (LayerUnavailableError, OSError) as exc:
        if not await allowed():
            raise SWITCHED_OFF from exc
        raise HTTPException(status_code=502, detail="Die Ebene ist nicht geladen: KP Front antwortet nicht.") from exc
    # The switch may have gone off since: its clean-up can have run before this copy was written.
    if not await allowed():
        map_layers.tidy(keep_utility=False)
        raise SWITCHED_OFF
    # Asked again each time: the browser's copy is no use once the switch is off.
    headers = {"ETag": f'"{path.name}"', "Cache-Control": "private, no-cache", "Vary": "Accept-Encoding"}
    if if_none_match and headers["ETag"] in if_none_match:
        return Response(status_code=status.HTTP_304_NOT_MODIFIED, headers=headers)
    if "gzip" in accept_encoding:
        headers["Content-Encoding"] = "gzip"
    else:
        body = await asyncio.to_thread(gzip.decompress, body)
    # Not `geo+json`: the board's transport reads `application/json` only.
    return Response(content=body, media_type="application/json", headers=headers)


type TileNumber = Annotated[int, Path(ge=0)]
type Zoom = Annotated[int, Path(ge=0, le=22)]


@router.get(
    "/own-map/",
    response_model=OwnMapOut,
)
async def get_own_map() -> OwnMapOut:
    """Whether this server holds its own copy of the swisstopo base map and aerial photo (open)."""

    def copy(kind: MapKind) -> OwnMapCopyOut | None:
        own = map_layers.own_map(kind)
        if own is None:
            return None
        version = own.path.stem.rpartition("-")[2]
        return OwnMapCopyOut(version=version, bounds=own.bounds, min_zoom=own.min_zoom, max_zoom=own.max_zoom)

    return OwnMapOut(base=copy("base"), photo=copy("photo"))


@router.get(
    "/own-map/{kind}/{z}/{x}/{y}",
    response_class=Response,
    responses=refusals({404: "The copy does not hold this tile."}) | {200: {"content": {"image/jpeg": {}}}},
)
async def get_own_map_tile(kind: MapKind, z: Zoom, x: TileNumber, y: TileNumber) -> Response:
    """One tile of the own copy: a vector tile (`base`) or a JPEG (`photo`). Open."""
    own = map_layers.own_map(kind)
    tile = await asyncio.to_thread(own.tile, z, x, y) if own else None
    if tile is None:
        raise HTTPException(status_code=404, detail="Kachel nicht vorhanden")
    media_type = "application/x-protobuf" if kind == "base" else "image/jpeg"
    return Response(content=tile, media_type=media_type, headers={"Cache-Control": "public, max-age=86400"})


@router.get(
    "/{layer_id}/tiles/{z}/{x}/{y}",
    response_class=Response,
    responses=refusals(
        {404: "No such tile.", 502: "The Kanton's map service does not answer, or the layer is not known."}
    )
    | {200: {"content": {"image/png": {}}}},
)
async def get_map_layer_tile(
    layer_id: str,
    z: Zoom,
    x: TileNumber,
    y: TileNumber,
    current_user: CurrentUser,
    db: Annotated[AsyncSession, Depends(get_db)],
) -> Response:
    """One picture tile of a flood layer, handed through from the Kanton's map service."""
    await _release(db)
    if x >= 2**z or y >= 2**z:
        raise HTTPException(status_code=404, detail="Kachel nicht vorhanden")
    layer = await map_layers.find_layer(layer_id) if settings.kp_front_layers_configured else None
    if layer is None or not layer.hazard:
        # Not a 404: the map draws that as an empty tile, which reads as «no danger».
        raise HTTPException(status_code=502, detail="Diese Gefahrenkarte ist zurzeit nicht bekannt.")
    try:
        body, media_type = await map_layers.hazard_tile(layer, z, x, y)
    except LayerUnavailableError as exc:
        raise HTTPException(status_code=502, detail="Der Kartendienst des Kantons antwortet nicht.") from exc
    return Response(content=body, media_type=media_type, headers={"Cache-Control": "private, max-age=3600"})
