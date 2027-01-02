# Map layers on the Lagekarte

The Lagekarte shows the map that KP Front shows: swisstopo's base map (day and dark), the aerial
photo, and the layers that the station keeps in KP Front. They stay two separate map screens.

| What | Comes from | Needs |
| --- | --- | --- |
| Base map, aerial photo | swisstopo, straight to the browser | internet, or the own copy below |
| «Oberflächenabfluss» | the federal map, straight to the browser | internet |
| Flood areas («Gefahren») | the Kanton's map service, handed through by this backend | KP Front configured, internet |
| Hydrants, water pipes, valves, sewers, manholes, gas | KP Front's files, copied to this server | KP Front configured **and** the station's switch |

Without KP Front configured there is the base map, the aerial photo and «Oberflächenabfluss»; the
rest is absent.

## Set it up

1. In KP Front: `/admin` → Verbindungen → «Kartenebenen für KP Rück» (or `MAP_LAYERS_READ_KEY` in its
   environment): a key of at least 24 characters, e.g. `openssl rand -hex 32`. It reads the map layers
   and the offline map and opens nothing else. Until it is set, KP Front answers nobody.
2. Here, in the environment (both or neither, one alone stops the boot):

   | Variable | Meaning |
   | --- | --- |
   | `KP_FRONT_LAYERS_URL` | KP Front's list in full, e.g. `https://front.example.org/api/integrations/map-layers` |
   | `KP_FRONT_LAYERS_KEY` | **Secret.** That read key, sent as a bearer token |
   | `MAP_LAYERS_DIR` | Where the copies lie. Set in the images and the compose file |

3. **Read the data agreement with the utilities first.** Then an admin switches on
   Einstellungen → Allgemein → «Leitungen und Hydranten». It is off by default. Switched off again,
   the copies on this server are deleted.

KP Rück Offline needs the same two variables: it has its own copies, so the pipes and the base map
stay there without internet.

The demo never reads KP Front.

## Who sees what

- The layers need a signed-in user (`GET /api/map-layers/…`). A link page – wall display, `/feld`,
  Reko, `/alarm` – gets none of them.
- Only the geometry is copied. The cadastre's attributes stay in KP Front.
- Electricity and solar do not come along (`UTILITY_GROUPS`, `HAZARD_GROUPS` in
  `backend/app/services/map_layers.py`).

## What the map does

- The base map and the pins come first. The layers load once the base map of the first view is there, after
  4 seconds at the latest. A layer that is on and not there yet is named on the map («Wird geladen»).
- Further out than zoom 15.75, manholes and valves are left out («erst beim Hineinzoomen sichtbar» in
  «Ebenen»; the A4 sheet says it too) and the pipes are faint. Hydrants show at every zoom. KP Front draws all
  of them at every zoom.
- The names of the base map lie above the layers, pins above all. On the aerial photo and on a raster base
  map there are no names of their own to lift.
- The legend explains the flood areas in the words of the federal model for hazard maps, whose colours the
  cantons use. It does so for a picture layer with «Hochwasser» or «gefahrengebiet» in its name or id.
- A layer loads when somebody switches it on. This server fetches a file from KP Front once per
  version and keeps it; while KP Front is away the last copy serves, and «Ebenen» says so.
- While an Elementarereignis is open, sewers, manholes and flood areas are on by themselves. A
  switch the operator touched stays as they left it. «Alle Ebenen aus» switches every layer off, and the
  storm switches none on again in that Ereignis. Sperrungen and vehicles are not layers and stay.
- The choice is kept per browser tab and Ereignis. The A4 print takes the same layers along.
- A layer that is on and did not load is named on the map and on paper: an empty map does not mean
  «keine Gefahr». The same while a storm is on and a hazard map cannot be had at all: on KP Rück
  Offline, or when KP Front is set up here but has never given its list. Without KP Front set up,
  the flood areas are never named.
- The date of the pipe data (the oldest file shown) stands beside the map's source. It is the date of
  the data on the map: where an older copy stands in, its own. The newer one is asked for every minute.
- The A4 print waits up to 20 seconds for its map and the layers. After that it prints with the base
  map alone and names the layers that are missing.

## The base map without internet

The backend copies KP Front's own slices of the swisstopo map (KP Front: `/admin` → Karten,
about 20 MB per municipality) at the start and every 6 hours. When the browser cannot reach
swisstopo, or the map mode is «Nur Offline», the Lagekarte reads that copy from this server – also
on Railway, as long as the backend itself is reachable, and whatever the «Kartenstil» is. The copy covers the
municipality and 350 m around it. For a view that reaches further, and without a copy, the offline
tiles of the tile server take over where they cover it ([`OFFLINE_MAPS.md`](OFFLINE_MAPS.md)). Where
neither does, the map says that its ground is missing.

The copied aerial photo ends at zoom 17 (about one metre per pixel), for a wide area sooner. Flood areas and
«Oberflächenabfluss» have no copy; KP Rück Offline does not offer them, and says so in a storm.

## In the code

| Where | What |
| --- | --- |
| `backend/app/services/map_layers.py` | list, copies, flood tiles, own map |
| `frontend/lib/swisstopo-style.ts` | KP Front's drawing rules for the swisstopo tiles |
| `frontend/lib/hooks/use-map-layers.ts` | what is on, its data, its state – the board's map and the print share it |
| `frontend/components/map/layer-panel.tsx`, `map-layers.tsx`, `map-measure.tsx`, `map-place.tsx`, `map-notices.tsx` | the panel, the layers, measuring, the address search, the notices |

`MapView` shows all of it through one prop, `tools`; a map without `tools` has none of it.
