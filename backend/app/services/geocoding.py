"""Bounded online geocoding without forwarding credentials or storing queries in the DB."""

import asyncio
import json
import logging
import math
import re
import time
import unicodedata
from collections import Counter, OrderedDict
from contextvars import ContextVar
from datetime import timedelta
from html.parser import HTMLParser
from typing import Any, NamedTuple

import httpx
from sqlalchemy import func
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from ..config import settings
from ..models import GeocodingDispatch
from ..schemas.geocoding import AddressReverse, AddressSearch, AddressSuggestion
from .address_display import has_home_city, is_home_city
from .settings import HOME_CITY, get_station_coordinates, read

SWISS_BASE = "https://api3.geo.admin.ch/rest/services/ech"
ADDRESS_LAYER = "ch.swisstopo.amtliches-gebaeudeadressverzeichnis"
DISPATCH_INTERVAL = timedelta(milliseconds=1600)  # <=38 requests per rolling minute across workers
CACHE_TTL = 300
CACHE_LIMIT = 128
MAX_RESPONSE_BYTES = 128 * 1024
REQUEST_TIMEOUT = 5.0
STATION_BOX_DELTA = 0.05  # degrees, ~5 km: the same box the board builds (frontend lib/geocoding.ts)
_request_active: ContextVar[bool] = ContextVar("geocoding_request", default=False)


class _PrivateProviderLog(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        # httpx's INFO request log includes the full query URL. Other HTTP clients keep logging.
        return not _request_active.get()


logging.getLogger("httpx").addFilter(_PrivateProviderLog())
logger = logging.getLogger(__name__)


class GeocodingBusyError(Exception):
    """A previous caller used this installation's shared upstream allowance."""


class GeocodingUnavailableError(Exception):
    """The provider did not supply a bounded, successful response."""


class _LabelParts(HTMLParser):
    """A provider label read by its markup: `bold` is the text in <b>, `plain` the text outside
    <b> and <i>, `text` all of it. swisstopo marks the parts of a hit that way."""

    def __init__(self, value: object) -> None:
        super().__init__(convert_charrefs=True)
        self._open: list[str] = []
        self._chunks: list[tuple[str, str]] = []
        if isinstance(value, str):
            self.feed(value[:2000])
            self.close()

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag in ("b", "i"):
            self._open.append(tag)

    def handle_endtag(self, tag: str) -> None:
        if tag in self._open:
            self._open.remove(tag)

    def handle_data(self, data: str) -> None:
        self._chunks.append((self._open[-1] if self._open else "", data))

    def _joined(self, *tags: str) -> str:
        return " ".join(" ".join(data for tag, data in self._chunks if not tags or tag in tags).split())[:500]

    @property
    def text(self) -> str:
        return self._joined()

    @property
    def bold(self) -> str:
        return self._joined("b")

    @property
    def plain(self) -> str:
        return self._joined("")


def _label(value: object) -> str:
    """Provider text without its markup, whitespace squashed."""
    return _LabelParts(value).text


class _Hit(NamedTuple):
    """One provider hit in the provider's own parts."""

    head: str  # «Hauptstrasse 40»: street and house number – or, for a place, its name
    locality: str  # «4104 Oberwil BL»: postcode and town; "" when the provider names none
    numbered: bool  # the provider calls it an address with a house number
    label: str  # the whole label as plain text: the address when the parts are not known
    words: tuple[str, ...]  # the provider's words for the hit in `_words` spelling, repeats kept
    lat: float
    lon: float

    @property
    def address(self) -> str:
        """«Hauptstrasse 40, 4104 Oberwil BL» – what a pick stores. The display formatter
        (`address_display`) splits at the comma and leaves the station's own town out."""
        return ", ".join(filter(None, (self.head, self.locality))) or self.label

    @property
    def place(self) -> frozenset[str]:
        """The words that say where the hit is: all but its street and house number. A town the
        street is named after is among them only when the hit lies there – the «Genève» of a
        Rue de Genève in Lausanne is the street's."""
        return frozenset(Counter(self.words) - Counter(_words(self.head)))


_UMLAUTS = str.maketrans({"ä": "ae", "ö": "oe", "ü": "ue", "ß": "ss"})


def _words(text: str) -> list[str]:
    """Text in the one spelling typed and provider words are compared in: lower case, ä → ae
    (as swisstopo's `detail` writes it), no accents, no punctuation, «Hauptstr.» spelled out."""
    folded = unicodedata.normalize("NFKD", text.lower().translate(_UMLAUTS))
    words = re.findall(r"[a-z0-9]+", "".join(ch for ch in folded if not unicodedata.combining(ch)))
    return [word[:-3] + "strasse" if word.endswith("str") else word for word in words]


def _covers(typed: list[str], hit: _Hit) -> bool:
    """The hit holds all of the typed text: every typed word starts a word of the hit, each a
    word of its own. «Rue de Genève 7 Genève» is not held by a Rue de Genève in Lausanne."""
    free = list(hit.words)
    # The longest first: «zürich» must not take the «zürichbergstrasse» the next word needs.
    for part in sorted(typed, key=len, reverse=True):
        match = next((word for word in free if word.startswith(part)), None)
        if match is None:
            return False
        free.remove(match)
    return True


def _spelling(words: list[str]) -> list[str]:
    """Street and house number in the one spelling they are compared in: «Basler Strasse» is
    «Baslerstrasse», and a letter that ends the address belongs to the house number («40 a» is
    «40a»). Every other word boundary stays – «Im Hof» is not «Imhof», «1 2» is not «12», and
    the «1 A» of a «Route 1 A 30» is not a «1A»."""
    spelled: list[str] = []
    for index, word in enumerate(words):
        number_letter = index == len(words) - 1 and len(word) == 1 and word.isalpha()
        if spelled and (word == "strasse" or (number_letter and spelled[-1].isdigit())):
            spelled[-1] += word
        else:
            spelled.append(word)
    return spelled


def _names(typed: list[str], hit: _Hit) -> bool:
    """The typed text IS this address: it begins with the hit's street and house number, and
    whatever follows them – postcode, town, canton – says where the hit is (`_Hit.place`)."""
    if not hit.numbered or not hit.locality:
        return False
    address = _spelling(_words(hit.head))
    return any(
        _spelling(typed[:count]) == address and hit.place.issuperset(typed[count:])
        for count in range(1, len(typed) + 1)
    )


def _in_box(hit: _Hit, viewbox: str | None) -> bool:
    """Inside the search box around the station («west,south,east,north»); True without one."""
    if viewbox is None:
        return True
    west, south, east, north = (float(part) for part in viewbox.split(","))
    return west <= hit.lon <= east and south <= hit.lat <= north


def _suggestions(
    typed: str, hits: list[_Hit], home_city: str, viewbox: str | None, source: str, attribution: str
) -> list[AddressSuggestion]:
    """The hits in the order the list shows them, ten at most.

    First what names the typed address, then what holds every typed word, then the provider's
    loose matches – the station's area first in each group, the provider's order after that.
    The area is the station's own town (`home_city`, the Einsatzgebiet: the rule the board
    leaves the town out by) inside the search box around the Magazin. A town of the same name
    elsewhere is outside; with no home city set there is no area and nothing is outside.

    `exact` goes to the ONE hit a client may pin without the operator picking it: the only
    address in the area that the typed text names. Two of them, or none, and typed text stays
    without coordinates – a loose hit pinned by distance is a card in the wrong town.
    """
    words = _words(typed)
    # One row per address and spot (to about ten metres): the local and the broad call answer
    # the same hit, and swisstopo lists one building under two kinds.
    unique = list({(hit.address, round(hit.lat, 4), round(hit.lon, 4)): hit for hit in hits}.values())
    inside = {hit: is_home_city(hit.locality, home_city) and _in_box(hit, viewbox) for hit in unique}
    named = {hit for hit in unique if _names(words, hit)}
    pinnable = [hit for hit in named if inside[hit]]
    exact = pinnable[0] if len(pinnable) == 1 else None

    def rank(hit: _Hit) -> tuple[int, bool]:
        return (0 if hit in named else 1 if _covers(words, hit) else 2, not inside[hit])

    return [
        AddressSuggestion(
            id=f"{source}:{hit.lat}:{hit.lon}:{hit.label}",
            display_name=hit.label,
            lat=hit.lat,
            lon=hit.lon,
            formattedAddress=hit.address,
            attribution=attribution,
            exact=hit is exact,
            outside_area=has_home_city(home_city) and not inside[hit],
        )
        for hit in sorted(unique, key=rank)[:10]
    ]


def _coordinate(value: object, limit: int) -> float:
    if isinstance(value, bool) or not isinstance(value, (str, int, float)):
        raise ValueError("Invalid coordinate")
    number = float(value)
    if not math.isfinite(number) or not -limit <= number <= limit:
        raise ValueError("Invalid coordinate")
    return number


def _distance(lat: float, lon: float, other_lat: float, other_lon: float) -> float:
    dlat, dlon = math.radians(other_lat - lat), math.radians(other_lon - lon)
    a = (
        math.sin(dlat / 2) ** 2
        + math.cos(math.radians(lat)) * math.cos(math.radians(other_lat)) * math.sin(dlon / 2) ** 2
    )
    return 6371000 * 2 * math.asin(math.sqrt(min(1, a)))


async def reserve_dispatch(db: AsyncSession) -> None:
    """Commit one atomic reservation, without queueing callers or retaining their queries."""
    statement = insert(GeocodingDispatch).values(id=1, next_request_at=func.clock_timestamp() + DISPATCH_INTERVAL)
    reservation = statement.on_conflict_do_update(
        index_elements=[GeocodingDispatch.id],
        set_={"next_request_at": func.clock_timestamp() + DISPATCH_INTERVAL},
        where=GeocodingDispatch.next_request_at <= func.clock_timestamp(),
    ).returning(GeocodingDispatch.id)
    reserved = (await db.execute(reservation)).scalar_one_or_none()
    await db.commit()
    if reserved is None:
        raise GeocodingBusyError


class Geocoder:
    """One small per-worker memory cache; the database gate covers all worker caches."""

    def __init__(self) -> None:
        self.cache: OrderedDict[tuple[str, tuple[tuple[str, str], ...]], tuple[float, Any]] = OrderedDict()

    async def _fetch(self, url: str, parameters: dict[str, str]) -> Any:
        marker = _request_active.set(True)
        try:
            async with asyncio.timeout(REQUEST_TIMEOUT):
                async with (
                    httpx.AsyncClient(
                        timeout=httpx.Timeout(3, connect=2),
                        follow_redirects=False,
                        trust_env=False,
                        headers={
                            "User-Agent": "KP-Rueck-Geocoding/1.0",
                            "Accept": "application/json",
                            "Accept-Encoding": "identity",
                        },
                    ) as client,
                    client.stream("GET", url, params=parameters) as response,
                ):
                    if (
                        response.status_code != 200
                        or response.headers.get("content-encoding", "identity") != "identity"
                    ):
                        raise GeocodingUnavailableError
                    body = bytearray()
                    async for chunk in response.aiter_bytes(chunk_size=16384):
                        body.extend(chunk)
                        if len(body) > MAX_RESPONSE_BYTES:
                            raise GeocodingUnavailableError
                    return json.loads(body)
        except (httpx.HTTPError, TimeoutError, ValueError):
            raise GeocodingUnavailableError from None
        finally:
            _request_active.reset(marker)

    async def _lookup(
        self, db: AsyncSession, url: str, parameters: dict[str, str], *, wait_for_slot: bool = False
    ) -> Any:
        """Cached provider call behind the shared dispatch gate.

        `wait_for_slot`: a follow-up call of the same search (the broad swisstopo query after
        the local one) waits for the next slot once instead of failing – the first call has just
        taken the current one."""
        key = (url, tuple(sorted(parameters.items())))
        now = time.monotonic()
        for stale in [entry for entry, (expiry, _) in self.cache.items() if expiry <= now]:
            del self.cache[stale]
        if key in self.cache:
            self.cache.move_to_end(key)
            return self.cache[key][1]
        try:
            await reserve_dispatch(db)
        except GeocodingBusyError:
            if not wait_for_slot:
                raise
            await asyncio.sleep(DISPATCH_INTERVAL.total_seconds())
            await reserve_dispatch(db)
        payload = await self._fetch(url, parameters)
        self.cache[key] = (time.monotonic() + CACHE_TTL, payload)
        while len(self.cache) > CACHE_LIMIT:
            self.cache.popitem(last=False)
        return payload

    async def search(self, db: AsyncSession, query: AddressSearch) -> list[AddressSuggestion]:
        """The provider's hits for the typed text, ranked and marked by `_suggestions`."""
        if settings.geocoding_provider == "disabled":
            return []
        swiss = settings.geocoding_provider == "swisstopo"
        if swiss and query.countrycodes and "ch" not in query.countrycodes.split(","):
            return []
        # The box around the station is the search's bias when the caller sends none (/alarm and
        # /feld cannot read the settings), and with the home city it is the station's area.
        station_box = await _station_viewbox(db)
        home_city = await read(db, HOME_CITY)
        viewbox = query.viewbox or station_box
        if swiss:
            # SearchServer ranks nationwide and its bbox is a HARD filter, unlike Nominatim's
            # viewbox bias: «Bahnhofstrasse 22» broad gives ten hits in GR and VS, none near the
            # station. So ask inside the station's box first. Go broad as well when no hit there
            # is the typed address or holds every typed word: the text names something the box
            # does not have – another town or postcode («Bahnhofstrasse 1 Zürich» is not Oberwil's
            # Bahnhofstrasse), a Nachbarhilfe address, a place further away.
            parameters = {
                "searchText": query.q,
                "type": "locations",
                "origins": "address,gazetteer,zipcode",
                "limit": "10",
                "sr": "4326",
            }
            hits: list[_Hit] = []
            bbox = _lv95_bbox(viewbox) if viewbox else None
            if bbox:
                # The bbox is read in the request's `sr`, and only the Swiss grids filter;
                # attrs.lat/lon stay WGS84 either way.
                local = {**parameters, "sr": "2056", "bbox": bbox}
                hits = _swiss_hits(await self._lookup(db, SWISS_BASE + "/SearchServer", local))
            typed = _words(query.q)
            if not any(_names(typed, hit) or _covers(typed, hit) for hit in hits):
                try:
                    hits += _swiss_hits(
                        await self._lookup(db, SWISS_BASE + "/SearchServer", parameters, wait_for_slot=bbox is not None)
                    )
                except GeocodingBusyError:
                    # The box's own hits stand without the wide ones; none of them is the typed
                    # address, so nothing is pinned unasked.
                    if not hits:
                        raise
                except GeocodingUnavailableError:
                    # The same fallback, but here the provider failed, not our own gate: say so,
                    # or other towns vanish from the list without a trace. No query in the log.
                    if not hits:
                        raise
                    logger.warning("Wide address search failed; answering with the station box's hits only")
            return _suggestions(query.q, hits, home_city, station_box, "swisstopo", "© Data: swisstopo")
        base = settings.geocoding_nominatim_url
        if not base:
            raise GeocodingUnavailableError
        parameters = {"q": query.q, "format": "jsonv2", "addressdetails": "1", "limit": "10"}
        if query.countrycodes:
            parameters["countrycodes"] = query.countrycodes
        if viewbox:
            parameters.update(viewbox=viewbox, bounded="0")
        payload = await self._lookup(db, base + "/search", parameters)
        if not isinstance(payload, list):
            raise GeocodingUnavailableError
        hits = [hit for entry in payload[:10] if (hit := _nominatim_hit(entry)) is not None]
        return _suggestions(query.q, hits, home_city, station_box, "nominatim", "© OpenStreetMap contributors")

    async def reverse(self, db: AsyncSession, point: AddressReverse) -> str | None:
        if settings.geocoding_provider == "disabled":
            return None
        if settings.geocoding_provider == "nominatim":
            if not settings.geocoding_nominatim_url:
                raise GeocodingUnavailableError
            payload = await self._lookup(
                db,
                settings.geocoding_nominatim_url + "/reverse",
                {
                    "lat": str(point.lat),
                    "lon": str(point.lon),
                    "format": "jsonv2",
                    "addressdetails": "1",
                },
            )
            if isinstance(payload, dict) and payload.get("error"):
                return None
            hit = _nominatim_hit(payload)
            return hit.address if hit else None
        latitude_delta = math.degrees(100 / 6371000)
        longitude_delta = latitude_delta / max(math.cos(math.radians(point.lat)), 0.000001)
        extent = (
            max(-180, point.lon - longitude_delta),
            max(-90, point.lat - latitude_delta),
            min(180, point.lon + longitude_delta),
            min(90, point.lat + latitude_delta),
        )
        payload = await self._lookup(
            db,
            SWISS_BASE + "/MapServer/identify",
            {
                "geometry": ",".join(str(value) for value in extent),
                "geometryType": "esriGeometryEnvelope",
                "layers": "all:" + ADDRESS_LAYER,
                "tolerance": "0",
                "sr": "4326",
                "geometryFormat": "geojson",
                "returnGeometry": "true",
                "limit": "200",
            },
        )
        if not isinstance(payload, dict) or not isinstance(payload.get("results"), list):
            raise GeocodingUnavailableError
        candidates: list[tuple[float, str]] = []
        for entry in payload["results"][:200]:
            if not isinstance(entry, dict):
                continue
            geometry, properties = entry.get("geometry"), entry.get("properties")
            if not isinstance(geometry, dict) or not isinstance(properties, dict) or geometry.get("type") != "Point":
                continue
            coordinates = geometry.get("coordinates")
            if not isinstance(coordinates, list) or len(coordinates) < 2:
                continue
            try:
                lon, lat = _coordinate(coordinates[0], 180), _coordinate(coordinates[1], 90)
            except ValueError:
                continue
            label = _address_label(properties)
            distance = _distance(point.lat, point.lon, lat, lon)
            if label and distance <= 100:
                candidates.append((distance, label))
        return min(candidates)[1] if candidates else None


def _address_label(properties: dict[str, Any]) -> str:
    """«Bahnhofstrasse 6, 4104 Oberwil BL» from an identify hit on the official address layer.
    Its `label` is the numeric address id (EGAID), not text – the address is in its parts."""
    street = " ".join(filter(None, (_label(properties.get("stn_label")), _label(properties.get("adr_number")))))
    return ", ".join(filter(None, (street, _label(properties.get("zip_label")))))


async def _station_viewbox(db: AsyncSession) -> str | None:
    """«west,south,east,north» around the configured station, or None when it has no coordinates."""
    station = await get_station_coordinates(db)
    if station is None:
        return None
    lat, lon = station
    west, south, east, north = (
        lon - STATION_BOX_DELTA,
        lat - STATION_BOX_DELTA,
        lon + STATION_BOX_DELTA,
        lat + STATION_BOX_DELTA,
    )
    # A stored «nan» or a pole-side latitude would send a box the provider rejects: search broad.
    if not all(math.isfinite(v) for v in (west, south, east, north)):
        return None
    if not (west >= -180 and east <= 180 and south >= -90 and north <= 90):
        return None
    return ",".join(str(round(v, 6)) for v in (west, south, east, north))


def _swiss_hits(payload: object) -> list[_Hit]:
    """The hits of one SearchServer answer, ten at most; an answer without `results` is no answer."""
    results = payload.get("results") if isinstance(payload, dict) else None
    if not isinstance(results, list):
        raise GeocodingUnavailableError
    return [hit for entry in results[:10] if (hit := _swiss_hit(entry)) is not None]


def _swiss_hit(entry: object) -> _Hit | None:
    """One SearchServer hit, read by the parts its label marks (`attrs.origin` says which):

    - address: «Hauptstrasse 40 <b>4104 Oberwil BL</b>»; a street without a house number is
      «Hauptstrasse # <b>4104 Oberwil BL</b>»
    - zipcode: «<b>4104 - Oberwil BL</b>»
    - gazetteer: «<i>Flurname swisstopo</i> <b>Bruderholz</b> (BL) - Oberwil (BL)» – kind, name,
      canton, municipality

    Any other shape keeps its plain label as the address.
    """
    attrs = entry.get("attrs") if isinstance(entry, dict) else None
    if not isinstance(attrs, dict):
        return None
    try:
        lat, lon = _coordinate(attrs.get("lat"), 90), _coordinate(attrs.get("lon"), 180)
    except ValueError:
        return None
    parts = _LabelParts(attrs.get("label"))
    if not parts.text:
        return None
    head, locality, numbered = "", "", False
    origin = attrs.get("origin")
    if origin == "address" and parts.plain and parts.bold:
        head, locality = parts.plain.removesuffix("#").rstrip(), parts.bold
        numbered = not parts.plain.endswith("#")
    elif origin == "zipcode":
        locality = parts.bold.replace(" - ", " ", 1)
    elif origin == "gazetteer":
        municipality = parts.plain.partition(" - ")[2]
        if parts.bold and municipality:
            head, locality = parts.bold, municipality
    # `detail` adds the municipality and the canton in words. Its numbers are not the address's:
    # beside the label's own it holds the municipality's BFS number, which reads like a postcode.
    words = _words(parts.text)
    words += [
        word for word in dict.fromkeys(_words(_label(attrs.get("detail")))) if not (word.isdigit() or word in words)
    ]
    return _Hit(head, locality, numbered, parts.text, tuple(words), lat, lon)


def _lv95(lat: float, lon: float) -> tuple[float, float]:
    """WGS84 → LV95 (E, N) by swisstopo's approximate formulas – about a metre, plenty for a box."""
    p = (lat * 3600 - 169028.66) / 10000
    q = (lon * 3600 - 26782.5) / 10000
    east = 2600072.37 + 211455.93 * q - 10938.51 * q * p - 0.36 * q * p**2 - 44.54 * q**3
    north = 1200147.07 + 308807.95 * p + 3745.25 * q**2 + 76.63 * p**2 - 194.56 * q**2 * p + 119.79 * p**3
    return east, north


def _lv95_bbox(viewbox: str) -> str | None:
    """The client's WGS84 viewbox («west,south,east,north») as an LV95 SearchServer bbox, or None
    outside Switzerland's grid, where the formulas mean nothing."""
    west, south, east, north = (float(part) for part in viewbox.split(","))
    if not (west >= 5.5 and east <= 11 and south >= 45.5 and north <= 48.2):
        return None
    corners = [_lv95(lat, lon) for lat in (south, north) for lon in (west, east)]
    xs, ys = [c[0] for c in corners], [c[1] for c in corners]
    return ",".join(str(round(v)) for v in (min(xs), min(ys), max(xs), max(ys)))


def _nominatim_hit(entry: object) -> _Hit | None:
    """One Nominatim hit: street and locality from its structured `address`, not from the long
    `display_name`."""
    if not isinstance(entry, dict):
        return None
    try:
        lat, lon = _coordinate(entry.get("lat"), 90), _coordinate(entry.get("lon"), 180)
    except ValueError:
        return None
    label = _label(entry.get("display_name"))
    if not label:
        return None
    address = entry.get("address")
    if not isinstance(address, dict):
        address = {}
    road, number = _label(address.get("road")), _label(address.get("house_number"))
    head = " ".join(filter(None, (road, number)))
    city = next(
        (_label(address.get(key)) for key in ("city", "town", "village", "municipality") if address.get(key)), ""
    )
    locality = " ".join(filter(None, (_label(address.get("postcode")), city)))
    # A house number without a street is no address to pin typed text on.
    return _Hit(head, locality, bool(road and number), label, tuple(_words(label)), lat, lon)


geocoder = Geocoder()
