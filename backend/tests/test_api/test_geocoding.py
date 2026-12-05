"""Geocoding must authenticate before sharing data and obey one shared provider budget."""

import asyncio
import gzip
import json
import logging
from datetime import UTC, datetime, timedelta
from pathlib import Path

import httpx
import pytest
from pydantic import ValidationError
from sqlalchemy import delete
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.config import Settings, settings
from app.models import FeldDeviceClaim, GeocodingDispatch, Setting
from app.services import geocoding, share_links
from app.services.tokens import generate_feld_token, validate_feld_token
from tests.conftest import TEST_PASSWORD, feld_device_token, feld_unlock_token


def test_geocoding_openapi_documents_session_bound_device_or_alarm_link_authentication():
    from app.main import app

    spec = app.openapi()
    expected = {
        "GeocodingSessionCookie": ("cookie", "access_token"),
        "GeocodingFieldHeader": ("header", "X-Feld-Token"),
        "GeocodingFieldCookie": ("cookie", "feld-device-token"),
        "GeocodingIntakeHeader": ("header", "X-Intake-Token"),
    }
    for name, (location, credential) in expected.items():
        scheme = spec["components"]["securitySchemes"][name]
        assert (scheme["type"], scheme["in"], scheme["name"]) == ("apiKey", location, credential)
    for path in ("/api/geocoding/search", "/api/geocoding/reverse"):
        operation = spec["paths"][path]["get"]
        # Separate requirement objects mean OR; none permits anonymous access.
        assert operation["security"] == [{name: []} for name in expected]
        assert "401" in operation["responses"]


@pytest.fixture
def provider(monkeypatch):
    calls = []
    instance = geocoding.Geocoder()
    monkeypatch.setattr("app.api.geocoding.geocoder", instance)
    monkeypatch.setattr(settings, "geocoding_provider", "swisstopo")
    original_client = httpx.AsyncClient
    payload = {"results": [{"attrs": {"lat": 47, "lon": 7, "label": "<b>Example</b> &amp; Test 1"}}]}

    def handler(request):
        calls.append(request)
        return httpx.Response(200, json=payload)

    def make_client(**kwargs):
        assert kwargs["trust_env"] is False
        assert kwargs["follow_redirects"] is False
        return original_client(transport=httpx.MockTransport(handler), **kwargs)

    monkeypatch.setattr(geocoding.httpx, "AsyncClient", make_client)
    return instance, calls, payload


async def test_anonymous_and_early_field_stages_never_contact_provider(client, test_event, provider):
    _, calls, _ = provider
    assert (await client.get("/api/geocoding/search", params={"q": "Example"})).status_code == 401
    poster = generate_feld_token(test_event.id)
    picker = await feld_unlock_token(client, test_event)
    for credential in (poster, picker, "invalid"):
        assert (
            await client.get("/api/geocoding/search", params={"q": "Example"}, headers={"X-Feld-Token": credential})
        ).status_code == 401
        assert (
            await client.get(
                "/api/geocoding/reverse", params={"lat": 47, "lon": 7}, headers={"X-Feld-Token": credential}
            )
        ).status_code == 401
    assert calls == []


@pytest.mark.parametrize(
    ("path", "parameters"),
    [("search", {"q": "Example"}), ("reverse", {"lat": 47, "lon": 7})],
)
async def test_valid_board_cookie_is_an_alternative_to_field_auth(
    client, test_editor, db_session, provider, path, parameters
):
    test_editor.role = "viewer"
    await db_session.commit()
    login = await client.post("/api/auth/login", data={"username": test_editor.username, "password": TEST_PASSWORD})
    assert login.status_code == 200
    response = await client.get(f"/api/geocoding/{path}", params=parameters, headers={"X-Feld-Token": "invalid"})
    assert response.status_code == 200


async def test_alarm_link_finds_addresses_until_revoked_or_archived(
    client, db_session, test_event, provider, monkeypatch
):
    """/alarm is a token link with no login. Its Einsatzort search answered 401, which the page
    showed as «Keine Adressen gefunden.» for every street (owner, 24.11.2026: «Binningerstr»)."""
    _, calls, _ = provider
    monkeypatch.setattr(geocoding, "DISPATCH_INTERVAL", timedelta(0))
    token = await share_links.issue(db_session, "alarm", test_event.id)
    headers = {"X-Intake-Token": token}
    search = {"q": "Binningerstr"}
    assert (await client.get("/api/geocoding/search", params=search, headers=headers)).status_code == 200
    reverse = await client.get("/api/geocoding/reverse", params={"lat": 47, "lon": 7}, headers=headers)
    assert reverse.status_code == 200
    # Another link kind is not an alarm link.
    checkin = await share_links.issue(db_session, "checkin", test_event.id)
    assert (
        await client.get("/api/geocoding/search", params=search, headers={"X-Intake-Token": checkin})
    ).status_code == 401
    test_event.archived_at = datetime.now(UTC)
    await db_session.commit()
    assert (await client.get("/api/geocoding/search", params=search, headers=headers)).status_code == 401
    test_event.archived_at = None
    await share_links.revoke(db_session, "alarm", test_event.id)
    await db_session.commit()
    assert (await client.get("/api/geocoding/search", params=search, headers=headers)).status_code == 401
    assert len(calls) == 2
    assert all("x-intake-token" not in call.headers for call in calls)


@pytest.mark.parametrize("credential_location", ["header", "cookie"])
async def test_bound_device_admitted_but_revocation_blocks_even_cached_result(
    client,
    db_session,
    test_event,
    test_personnel,
    provider,
    credential_location,
):
    _, calls, _ = provider
    token = await feld_device_token(db_session, test_event.id, test_personnel.id)
    headers = {"X-Feld-Token": token} if credential_location == "header" else {}
    if credential_location == "cookie":
        client.cookies.set("feld-device-token", token)
    response = await client.get("/api/geocoding/search", params={"q": "Example"}, headers=headers)
    assert response.status_code == 200
    claims = validate_feld_token(token)
    claim = await db_session.get(FeldDeviceClaim, claims.claim_id)
    claim.revoked_at = datetime.now(UTC)
    await db_session.commit()
    assert (await client.get("/api/geocoding/search", params={"q": "Example"}, headers=headers)).status_code == 401
    assert len(calls) == 1
    assert "cookie" not in calls[0].headers
    assert "authorization" not in calls[0].headers
    assert "x-feld-token" not in calls[0].headers


async def test_search_normalizes_html_caches_and_throttles_new_queries(editor_client, provider, caplog):
    _, calls, _ = provider
    caplog.set_level(logging.INFO, logger="httpx")
    response = await editor_client.get("/api/geocoding/search", params={"q": "Example"})
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    assert response.json()[0]["formattedAddress"] == "Example & Test 1"
    assert response.json()[0]["lat"] == 47
    assert (await editor_client.get("/api/geocoding/search", params={"q": "Example"})).json() == response.json()
    busy = await editor_client.get("/api/geocoding/search", params={"q": "Different"})
    assert busy.status_code == 429
    assert busy.headers["retry-after"] == "2"
    assert len(calls) == 1
    assert calls[0].url.params["searchText"] == "Example"
    assert not any("api3.geo.admin.ch" in record.getMessage() for record in caplog.records)


@pytest.mark.parametrize(
    "parameters",
    [
        {"q": "xy"},
        {"q": "x" * 201},
        {"q": " " * 4},
        {"q": "Example", "countrycodes": "ch&evil=true"},
        {"q": "Example", "viewbox": "7,47,6,48"},
        {"q": "Example", "viewbox": "nan,47,8,48"},
    ],
)
async def test_invalid_search_never_contacts_provider(editor_client, provider, parameters):
    assert (await editor_client.get("/api/geocoding/search", params=parameters)).status_code == 422
    assert provider[1] == []


@pytest.mark.parametrize("point", [{"lat": 91, "lon": 7}, {"lat": 47, "lon": "nan"}, {"lat": 47, "lon": 181}])
async def test_invalid_reverse_never_contacts_provider(editor_client, provider, point):
    assert (await editor_client.get("/api/geocoding/reverse", params=point)).status_code == 422
    assert provider[1] == []


async def test_disabled_provider_and_non_swiss_search_do_not_dispatch(editor_client, provider, monkeypatch):
    assert (
        await editor_client.get("/api/geocoding/search", params={"q": "Example", "countrycodes": "de"})
    ).json() == []
    monkeypatch.setattr(settings, "geocoding_provider", "disabled")
    assert (await editor_client.get("/api/geocoding/search", params={"q": "Example"})).json() == []
    assert (await editor_client.get("/api/geocoding/reverse", params={"lat": 47, "lon": 7})).json() == {"address": None}
    assert provider[1] == []


def _address_hit(lon: float, lat: float, street: str, number: str) -> dict:
    """One identify hit on the official address layer, in swisstopo's shape: `label` is the
    numeric address id, the address itself comes in parts."""
    return {
        "geometry": {"type": "Point", "coordinates": [lon, lat]},
        "properties": {"stn_label": street, "adr_number": number, "zip_label": "4104 Oberwil BL", "label": 101149711},
    }


async def test_swiss_reverse_chooses_nearest_point_within_100m(editor_client, provider):
    _, calls, payload = provider
    payload["results"] = [
        _address_hit(7.1, 47.1, "Outside", "1"),
        _address_hit(7, 47.0002, "Further", "2"),
        _address_hit(7, 47.0001, "Bahnhofstrasse", "6"),
    ]
    response = await editor_client.get("/api/geocoding/reverse", params={"lat": 47, "lon": 7})
    assert response.json() == {"address": "Bahnhofstrasse 6, 4104 Oberwil BL"}
    assert calls[0].url.params["layers"] == "all:" + geocoding.ADDRESS_LAYER
    assert calls[0].url.params["geometryType"] == "esriGeometryEnvelope"
    assert calls[0].url.params["tolerance"] == "0"


async def test_swiss_reverse_does_not_invent_a_distant_address(editor_client, provider):
    provider[2]["results"] = [
        _address_hit(7.1, 47.1, "Outside", "1"),
    ]
    assert (await editor_client.get("/api/geocoding/reverse", params={"lat": 47, "lon": 7})).json() == {"address": None}


@pytest.mark.parametrize(
    "url",
    [
        "https://nominatim.openstreetmap.org",
        "https://NOMINATIM.openstreetmap.org./",
        "https://www.nominatim.openstreetmap.org",
        "https://user:secret@example.test",
        "https://example.test?q=x",
        "file:///tmp/geocoder",
        "https://example.test/#secret",
    ],
)
def test_public_nominatim_and_credential_urls_rejected(url):
    with pytest.raises(ValidationError):
        Settings(_env_file=None, geocoding_nominatim_url=url)


async def test_nominatim_adapter_preserves_viewbox_bias(editor_client, provider, monkeypatch):
    instance, _, _ = provider
    calls = []

    async def fetch(url, parameters):
        calls.append((url, parameters))
        return [
            {
                "lat": "47",
                "lon": "7",
                "display_name": "Long provider label",
                "address": {
                    "road": "Example Street",
                    "house_number": "1",
                    "postcode": "1000",
                    "city": "Test City",
                },
            }
        ]

    monkeypatch.setattr(settings, "geocoding_provider", "nominatim")
    monkeypatch.setattr(settings, "geocoding_nominatim_url", "http://geocoder.test/nominatim")
    monkeypatch.setattr(instance, "_fetch", fetch)
    response = await editor_client.get(
        "/api/geocoding/search",
        params={
            "q": "Example",
            "countrycodes": "de,ch",
            "viewbox": "6,46,8,48",
        },
    )
    assert response.status_code == 200
    assert response.json()[0]["formattedAddress"] == "Example Street 1, 1000 Test City"
    # No home city is set: nothing is marked, nothing may be pinned unasked.
    assert (response.json()[0]["exact"], response.json()[0]["outside_area"]) == (False, False)
    assert calls == [
        (
            "http://geocoder.test/nominatim/search",
            {
                "q": "Example",
                "format": "jsonv2",
                "addressdetails": "1",
                "limit": "10",
                "countrycodes": "ch,de",
                "viewbox": "6.0,46.0,8.0,48.0",
                "bounded": "0",
            },
        )
    ]


async def test_a_nominatim_hit_without_a_street_is_never_exact(editor_client, db_session, provider, monkeypatch):
    """A house number alone is no address: the bare text «123» is not pinned on it."""
    instance, _, _ = provider
    db_session.add(Setting(key="home_city", value="Test City"))
    await db_session.commit()

    async def fetch(url, parameters):
        address = {"house_number": "123", "postcode": "1000", "city": "Test City"}
        return [{"lat": "47", "lon": "7", "display_name": "123, Test City", "address": address}]

    monkeypatch.setattr(settings, "geocoding_provider", "nominatim")
    monkeypatch.setattr(settings, "geocoding_nominatim_url", "http://geocoder.test/nominatim")
    monkeypatch.setattr(instance, "_fetch", fetch)
    hits = (await editor_client.get("/api/geocoding/search", params={"q": "123"})).json()
    assert [(hit["formattedAddress"], hit["exact"], hit["outside_area"]) for hit in hits] == [
        ("123, 1000 Test City", False, False)
    ]


# Around Oberwil BL: the box the board sends when the station's coordinates are set.
OBERWIL_VIEWBOX = "7.5074,47.4643,7.6074,47.5643"


def _swiss_hit(label: str, lat: float, lon: float) -> dict:
    return {"attrs": {"origin": "address", "lat": lat, "lon": lon, "label": label}}


async def test_swisstopo_asks_inside_the_station_box_first(editor_client, provider, monkeypatch):
    """«Bahnhofstrasse 22» nationwide is ten hits in GR and VS; inside the box it is the region."""
    instance, _, _ = provider
    calls = []

    async def fetch(url, parameters):
        calls.append(parameters)
        return {"results": [_swiss_hit("Bahnhofstrasse 22 <b>4106 Therwil</b>", 47.499, 7.555)]}

    monkeypatch.setattr(instance, "_fetch", fetch)
    response = await editor_client.get(
        "/api/geocoding/search", params={"q": "Bahnhofstrasse 22", "viewbox": OBERWIL_VIEWBOX}
    )
    assert response.json()[0]["formattedAddress"] == "Bahnhofstrasse 22, 4106 Therwil"
    # One call: LV95 grid (the only one SearchServer's bbox filters in), the box around the station.
    assert len(calls) == 1
    assert calls[0]["sr"] == "2056"
    assert calls[0]["bbox"] == "2605176,1257060,2612725,1268190"


async def test_swisstopo_boxes_around_the_station_when_the_caller_sends_no_box(
    client, db_session, test_event, provider, monkeypatch
):
    """/alarm and /feld cannot read the settings, so they send no box. The server knows the
    station: «Binningerstr» broad is Münchenstein, Bottmingen, Allschwil – the box is Oberwil."""
    instance, _, _ = provider
    calls = []

    async def fetch(url, parameters):
        calls.append(parameters)
        return {"results": [_swiss_hit("Binningerstrasse 13 <b>4104 Oberwil BL</b>", 47.517, 7.553)]}

    monkeypatch.setattr(instance, "_fetch", fetch)
    db_session.add_all(
        [Setting(key="firestation_latitude", value="47.5143"), Setting(key="firestation_longitude", value="7.5574")]
    )
    await db_session.commit()
    token = await share_links.issue(db_session, "alarm", test_event.id)
    response = await client.get(
        "/api/geocoding/search", params={"q": "Binningerstr"}, headers={"X-Intake-Token": token}
    )
    assert response.json()[0]["formattedAddress"] == "Binningerstrasse 13, 4104 Oberwil BL"
    assert calls[0]["bbox"] == "2605176,1257060,2612725,1268190"


@pytest.mark.parametrize(("latitude", "longitude"), [("nan", "7.5574"), ("90", "7.5574"), ("47.5", "inf")])
async def test_station_box_is_skipped_when_the_stored_station_cannot_make_one(
    client, db_session, test_event, provider, monkeypatch, latitude, longitude
):
    """A stored «nan» or a pole latitude gives no valid box: the search goes broad instead.
    Nominatim takes the viewbox as sent (swisstopo already drops a box outside its grid)."""
    instance, _, _ = provider
    calls = []

    async def fetch(url, parameters):
        calls.append(parameters)
        return []

    monkeypatch.setattr(settings, "geocoding_provider", "nominatim")
    monkeypatch.setattr(settings, "geocoding_nominatim_url", "http://geocoder.test/nominatim")
    monkeypatch.setattr(instance, "_fetch", fetch)
    db_session.add_all(
        [Setting(key="firestation_latitude", value=latitude), Setting(key="firestation_longitude", value=longitude)]
    )
    await db_session.commit()
    token = await share_links.issue(db_session, "alarm", test_event.id)
    response = await client.get(
        "/api/geocoding/search", params={"q": "Binningerstr"}, headers={"X-Intake-Token": token}
    )
    assert response.status_code == 200
    assert calls and all("viewbox" not in call for call in calls)


async def test_swisstopo_goes_broad_when_the_box_finds_nothing(editor_client, provider, monkeypatch):
    instance, _, _ = provider
    calls = []

    async def fetch(url, parameters):
        calls.append(parameters)
        hits = [] if "bbox" in parameters else [_swiss_hit("Bahnhofstrasse 22 <b>3904 Naters</b>", 46.32, 7.99)]
        return {"results": hits}

    monkeypatch.setattr(instance, "_fetch", fetch)
    # The second call needs the next dispatch slot; it waits for it rather than answering 429.
    monkeypatch.setattr(geocoding, "DISPATCH_INTERVAL", timedelta(milliseconds=50))
    response = await editor_client.get("/api/geocoding/search", params={"q": "Naters", "viewbox": OBERWIL_VIEWBOX})
    assert response.status_code == 200
    assert response.json()[0]["formattedAddress"] == "Bahnhofstrasse 22, 3904 Naters"
    assert ["bbox" in call for call in calls] == [True, False]
    assert calls[1]["sr"] == "4326"


async def test_swisstopo_without_a_swiss_box_stays_broad(editor_client, provider, monkeypatch):
    instance, _, _ = provider
    calls = []

    async def fetch(url, parameters):
        calls.append(parameters)
        return {"results": []}

    monkeypatch.setattr(instance, "_fetch", fetch)
    monkeypatch.setattr(geocoding, "DISPATCH_INTERVAL", timedelta(0))
    # No station box, and a box outside Switzerland's grid (Berlin): one broad call each.
    for params in ({"q": "Example"}, {"q": "Other", "viewbox": "13,52,14,53"}):
        assert (await editor_client.get("/api/geocoding/search", params=params)).status_code == 200
    assert [call.get("bbox") for call in calls] == [None, None]


# swisstopo's own answers – see the file's `_comment`.
RECORDED = json.loads((Path(__file__).parent / "geocoding_recorded.json").read_text(encoding="utf-8"))


@pytest.fixture
async def recorded_search(editor_client, db_session, provider, monkeypatch):
    """Search a station in Oberwil BL (Magazin and home city set) against swisstopo's recorded
    answers. Answers the suggestions and which calls the search made – no test calls swisstopo.
    `answers` stands in for the recording of the typed text: what the box and the wide call
    answer, a list of recorded rows or the error the call ends in."""
    instance, _, _ = provider
    db_session.add_all(
        [
            Setting(key="firestation_latitude", value="47.5143"),
            Setting(key="firestation_longitude", value="7.5574"),
            Setting(key="home_city", value="Oberwil, BL"),
        ]
    )
    await db_session.commit()
    monkeypatch.setattr(geocoding, "DISPATCH_INTERVAL", timedelta(0))

    async def search(typed: str, answers: dict | None = None) -> tuple[list[dict], list[str]]:
        calls: list[str] = []

        async def fetch(url, parameters):
            calls.append("local" if "bbox" in parameters else "broad")
            answer = (answers or RECORDED[parameters["searchText"]])[calls[-1]]
            if isinstance(answer, Exception):
                raise answer
            return {"results": [{"attrs": attrs} for attrs in answer]}

        monkeypatch.setattr(instance, "_fetch", fetch)
        response = await editor_client.get("/api/geocoding/search", params={"q": typed})
        assert response.status_code == 200
        return response.json(), calls

    return search


def _rows(hits: list[dict]) -> list[tuple[str, bool, bool]]:
    return [(hit["formattedAddress"], hit["exact"], hit["outside_area"]) for hit in hits]


@pytest.mark.parametrize("typed", ["Hauptstrasse 40", "Hauptstr 40"])
async def test_the_one_typed_address_in_the_stations_area_is_exact(recorded_search, typed):
    """«Hauptstrasse 40» is an address in six towns inside the box around the Magazin. Only
    Oberwil's is the station's own: it leads the list, and it is the one hit a client may pin
    without the operator picking it. Every other town says that it is outside."""
    hits, calls = await recorded_search(typed)
    assert calls == ["local"]
    assert _rows(hits)[:6] == [
        ("Hauptstrasse 40, 4104 Oberwil BL", True, False),
        ("Hauptstrasse 40, 4105 Biel-Benken BL", False, True),
        ("Hauptstrasse 40, 4102 Binningen", False, True),
        ("Hauptstrasse 40, 4107 Ettingen", False, True),
        ("Hauptstrasse 40, 4153 Reinach BL", False, True),
        ("Hauptstrasse 40, 4147 Aesch BL", False, True),
    ]
    assert sorted(_rows(hits)[6:]) == [
        ("Hauptstrasse 40a, 4147 Aesch BL", False, True),
        ("Hauptstrasse 40a, 4153 Reinach BL", False, True),
    ]


@pytest.mark.parametrize(
    "typed",
    [
        "Hauptstrase 4",  # a typo: the provider answers with loose hits (Bahnhofstrasse 2, Hauptstrasse 21 …)
        "Hinter dem Schulhaus",  # free text: the provider answers «Hinter dem Pfandgraben» in Allschwil
        "Langegasse 10",  # an address in Binningen only – Oberwil has 103 to 109
        "Bahnhofstrasse 22",  # an address in Therwil and in Witterswil, not in Oberwil
        "Mühlemattstrasse 30",  # nothing near the station
        "Bahnhofstrasse 1 Zürich",  # names another town
    ],
)
async def test_typed_text_that_is_no_address_of_the_area_is_never_exact(recorded_search, typed):
    """The nearest hit used to be pinned for any of these: a card in the wrong street or town."""
    hits, _ = await recorded_search(typed)
    assert hits and not any(hit["exact"] for hit in hits)


@pytest.mark.parametrize(
    "typed",
    [
        "Haupt Strasse 40",  # «Strasse» written apart
        "Hauptstrasse 40, 4104 Oberwil BL",  # with the words that say where it is
    ],
)
async def test_the_typed_address_is_exact_in_another_spelling_of_it(recorded_search, typed):
    """The provider answers both texts with the recorded hits of «Hauptstrasse 40»."""
    hits, calls = await recorded_search(typed, RECORDED["Hauptstrasse 40"])
    assert calls == ["local"]
    assert _rows(hits)[0] == ("Hauptstrasse 40, 4104 Oberwil BL", True, False)
    assert [hit["exact"] for hit in hits].count(True) == 1


@pytest.mark.parametrize(
    ("typed", "answered_as"),
    [
        ("Hauptstrasse 4 0", "Hauptstrasse 40"),  # two numbers are not the house number 40
        # 2771 is Oberwil's BFS number in the hit's `detail`, not a postcode
        ("Hauptstrasse 40 2771", "Hauptstrasse 40"),
        # a word of the street does not say where: «Rue de Genève 7 Genève» is not Lausanne's
        ("Hauptstrasse 40 Hauptstrasse", "Hauptstrasse 40"),
        ("Lange Gasse 105", "Langegasse 10"),  # another street name: «Im Hof» is not «Imhof»
    ],
)
async def test_text_that_only_resembles_the_address_is_not_exact(recorded_search, typed, answered_as):
    """Whatever the provider makes of such a text – here it answers with the recorded hits of the
    address the text resembles, the one exact address of the area among them. No hit holds the
    text, so the search also asks wide."""
    hits, calls = await recorded_search(typed, {"local": RECORDED[answered_as]["local"], "broad": []})
    assert calls == ["local", "broad"]
    assert hits and not any(hit["exact"] for hit in hits)


async def test_a_letter_joins_the_house_number_and_no_number_in_the_street_name(recorded_search):
    """«30 a» is the house number «30a». A number inside the street name keeps its own word:
    «Route 1 A» is not the Route 1A. No recording holds such a street – the row is hand-made in
    swisstopo's shape."""
    answers = {"local": [_swiss_hit("Route 1A 30a <b>4104 Oberwil BL</b>", 47.5139, 7.555)["attrs"]], "broad": []}
    hits, _ = await recorded_search("Route 1A 30 a", answers)
    assert [hit["exact"] for hit in hits] == [True]
    hits, _ = await recorded_search("Route 1 A 30a", answers)
    assert [hit["exact"] for hit in hits] == [False]


async def test_the_typed_address_leads_and_another_town_is_marked(recorded_search):
    hits, _ = await recorded_search("Langegasse 10")
    assert _rows(hits) == [
        ("Langegasse 10, 4102 Binningen", False, True),
        ("Langegasse 103, 4104 Oberwil BL", False, False),
        ("Langegasse 105, 4104 Oberwil BL", False, False),
        ("Langegasse 107, 4104 Oberwil BL", False, False),
        ("Langegasse 109, 4104 Oberwil BL", False, False),
        ("Langegasse 10a, 4102 Binningen", False, True),
        ("Langegasse 10b, 4102 Binningen", False, True),
    ]


async def test_text_the_station_box_does_not_hold_is_searched_wide(recorded_search):
    """«Bahnhofstrasse 1 Zürich» inside the box is Oberwil's Bahnhofstrasse – ten hits, none of
    them Zürich. The box did not hold the typed text, so the search asks without it too."""
    hits, calls = await recorded_search("Bahnhofstrasse 1 Zürich")
    assert calls == ["local", "broad"]
    assert _rows(hits)[0] == ("Bahnhofstrasse 1, 8001 Zürich", False, True)
    assert all(hit["outside_area"] and hit["formattedAddress"].endswith("8001 Zürich") for hit in hits)
    # A typo is not in the box either; what the wide search adds ranks behind the station's own.
    hits, calls = await recorded_search("Hauptstrase 4")
    assert calls == ["local", "broad"]
    assert not any(hit["outside_area"] for hit in hits)


async def test_the_hits_of_the_box_stand_when_the_wide_search_fails(recorded_search):
    """The wide call is the second provider request of one search: when it is refused or fails,
    the operator still gets what the box holds – and none of that is pinned unasked."""
    local = RECORDED["Hauptstrase 4"]["local"]
    hits, calls = await recorded_search(
        "Hauptstrase 4", {"local": local, "broad": geocoding.GeocodingUnavailableError()}
    )
    assert calls == ["local", "broad"]
    assert len(hits) == len(local) and not any(hit["exact"] for hit in hits)


@pytest.mark.parametrize(
    ("typed", "stored"),
    [
        ("4410 Liestal", "Rosenstrasse 1a, 4410 Liestal"),  # «Rosenstrasse 1a <b>4410 Liestal</b>»
        ("4410 Liestal", "Wetterchrüzstrasse, 4410 Liestal"),  # no house number: «Wetterchrüzstrasse # <b>…</b>»
        ("4104", "4104 Oberwil BL"),  # a postcode: «<b>4104 - Oberwil BL</b>»
        # a place: «<i>Flurname swisstopo</i> <b>Bruderholz</b> (BL) - Oberwil (BL)»
        ("Bruderholz", "Bruderholz, Oberwil (BL)"),
        ("Bruderholz", "Bruderholz, Bottmingen"),
    ],
)
async def test_a_swisstopo_hit_is_stored_by_the_parts_of_its_label(recorded_search, typed, stored):
    """Street, a comma, postcode and town: the shape the display formatter leaves the home town
    out of. The label as one run of text («Langegasse 105 4104 Oberwil BL») filled the card."""
    hits, _ = await recorded_search(typed)
    assert stored in [hit["formattedAddress"] for hit in hits]


async def test_without_a_home_city_nothing_is_outside_and_nothing_is_exact(editor_client, provider, monkeypatch):
    """No home city, no area: the search cannot say «outside», and it pins nothing unasked. A
    label whose parts it does not know (a Landesgrenzstein without a municipality) stays whole."""
    instance, _, _ = provider

    async def fetch(url, parameters):
        return {"results": [{"attrs": attrs} for attrs in RECORDED["Hauptstrase 4"]["broad"]]}

    monkeypatch.setattr(instance, "_fetch", fetch)
    hits = (await editor_client.get("/api/geocoding/search", params={"q": "Hauptstrase 4"})).json()
    assert _rows(hits)[:4] == [
        ("Les 4 Vents, Val-de-Ruz", False, False),
        ("Root D4, Root", False, False),
        ("6.4/4, Val Müstair", False, False),
        ("Landesgrenzstein 124.4 () -", False, False),
    ]
    assert not any(hit["exact"] or hit["outside_area"] for hit in hits)


async def test_separate_workers_compete_for_one_database_dispatch_slot(test_engine):
    sessions = async_sessionmaker(test_engine, expire_on_commit=False)
    async with sessions() as db:
        await db.execute(delete(GeocodingDispatch))
        await db.commit()

    async def attempt():
        async with sessions() as db:
            try:
                await geocoding.reserve_dispatch(db)
                return True
            except geocoding.GeocodingBusyError:
                return False

    try:
        assert sum(await asyncio.gather(*(attempt() for _ in range(8)))) == 1
    finally:
        async with sessions() as db:
            await db.execute(delete(GeocodingDispatch))
            await db.commit()


async def test_cache_expiry_and_capacity(provider, db_session, monkeypatch):
    instance, _, _ = provider
    monkeypatch.setattr(geocoding, "reserve_dispatch", lambda db: asyncio.sleep(0))
    monkeypatch.setattr(geocoding, "CACHE_LIMIT", 2)
    for q in ("one", "two", "three"):
        await instance.search(db_session, geocoding.AddressSearch(q=q))
    assert len(instance.cache) == 2
    for key, (_, value) in list(instance.cache.items()):
        instance.cache[key] = (0, value)
    await instance.search(db_session, geocoding.AddressSearch(q="four"))
    assert len(instance.cache) == 1


@pytest.mark.parametrize("failure", ["redirect", "oversize", "invalid_json", "timeout", "compressed"])
async def test_provider_failures_are_bounded_and_do_not_leak_query(editor_client, provider, monkeypatch, failure):
    # The provider fixture wraps this class; use a distinct captured original from httpx's implementation.
    from httpx._client import AsyncClient

    calls = []

    async def handler(request):
        calls.append(request)
        if failure == "redirect":
            return httpx.Response(302, headers={"location": "https://other.test"})
        if failure == "oversize":
            return httpx.Response(200, content=b"x" * (geocoding.MAX_RESPONSE_BYTES + 1))
        if failure == "invalid_json":
            return httpx.Response(200, content=b"not json")
        if failure == "compressed":
            return httpx.Response(200, content=gzip.compress(b'{"results":[]}'), headers={"Content-Encoding": "gzip"})
        await asyncio.sleep(0.05)
        return httpx.Response(200, json={})

    monkeypatch.setattr(
        geocoding.httpx, "AsyncClient", lambda **kwargs: AsyncClient(transport=httpx.MockTransport(handler), **kwargs)
    )
    monkeypatch.setattr(geocoding, "REQUEST_TIMEOUT", 0.01 if failure == "timeout" else 5)
    response = await editor_client.get("/api/geocoding/search", params={"q": "Private example"})
    assert response.status_code == 503
    assert "Private example" not in response.text
    assert len(calls) == 1


@pytest.mark.parametrize("path,parameters", [("search", {"q": "Example"}), ("reverse", {"lat": 47, "lon": 7})])
async def test_per_client_limit_applies_even_without_provider_dispatch(editor_client, monkeypatch, path, parameters):
    from app.middleware.rate_limit import RateLimits, limiter

    monkeypatch.setattr(settings, "geocoding_provider", "disabled")
    limiter.reset()
    limiter.enabled = True
    try:
        for _ in range(int(RateLimits.FELD.split("/")[0])):
            assert (await editor_client.get(f"/api/geocoding/{path}", params=parameters)).status_code == 200
        blocked = await editor_client.get(f"/api/geocoding/{path}", params=parameters)
        assert blocked.status_code == 429
        assert "Retry-After" in blocked.headers
    finally:
        limiter.enabled = False
        limiter.reset()
