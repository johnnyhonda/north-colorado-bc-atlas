# North Colorado BC Atlas

Live at **https://north-colorado-bc-atlas.johnnyhonda.com** (AWS; see [Hosting on AWS](#hosting-on-aws)).

A 3D backcountry planning map and snow forecast for northern Colorado: **Cameron Pass**, **Rabbit Ears Pass** (with Buffalo Pass) and **Steamboat Resort**. Static site with no build step, plus a small Cloudflare Worker.

Ported from [Wasatch BC Atlas](https://github.com/skitech007/wasatch-bc-atlas) by Matt Sanford, which covers the Central Wasatch. The map, terrain modelling, forecast method and app shell are his; this fork re-points them at Colorado data.

## Run locally

```bash
python3 -m http.server 8080
```

Then open http://localhost:8080. The pages work without the Worker; the live CAIC areas, avalanche sheet, scorecard and saved wind need it. To run the site and the Worker together:

```bash
npx wrangler@4 dev
```

## What's in it

- **Home** (`index.html`): Snowfall and Backcountry tiles, and a radar button for Forecast Accuracy.
- **Snowfall** (`resorts.html`): a card for each forecast point in `data/resorts.json`, with its next 15 days over its terrain in shaded relief. Points are grouped Resort (Steamboat) and Backcountry: Cameron Pass (the CO 14 summit lot) and Rabbit Ears Pass (the Walton Creek trailhead on the West Summit).
- **Forecast** (`forecast.html?r=steamboat|cameron-pass|rabbit-ears`): one point's snow forecast. It has next 15 days, day/night, hourly, live cams (Steamboat's YouTube streams), what fell at its SNOTEL, the NWS discussion and the models.
- **Backcountry** (`backcountry.html`): the 3D map.
  - Slope, aspect, avalanche-rose and low-angle shading; ATES terrain class and runout reach.
  - CAIC forecast areas; 18 tours.
  - Each tour has a route check (terrain class, overhead hazard, terrain traps, steepness, treeline bands, today's forecast at the nearest point), GPS recording and offline map saving.
  - The Avalanche button opens CAIC's rating for the area you're looking at, with ratings below, near and above treeline, the last 8 days, red-flag numbers and CAIC's videos.
- **Forecast Accuracy** (`scorecard.html`): how the Steamboat forecast has done against the Dry Lake SNOTEL, built nightly by the Worker.

## Files

- `app.js`, `app.css`, `backcountry.css`, `dem.js`, `tile-worker.js`: the map, its layers and tours, and terrain maths in workers.
- `risk.js`, `avalanche.js`: the avalanche sheet and red-flag thresholds.
- `forecast-data.js`, `snow.js`, `snowbars.js`, `forecast.js`, `resorts.js`, `scorecard.js`: forecast fetching, blending, snow maths and pages.
- `worker/index.js`, `wrangler.jsonc`: the Cloudflare Worker. Each morning it saves Steamboat's forecast, the Dry Lake readings and ridgetop wind (KV), and learns the temperature and wind corrections. It serves these routes:

  | Route | What it serves |
  |---|---|
  | `/api/avalanche?lat=&lon=` | CAIC danger at a point: today by treeline band, 8-day history, ridgetop wind |
  | `/api/caic-zones` | today's CAIC forecast areas for the map |
  | `/api/scorecard`, `/api/corrections`, `/api/widget` | the scorecard, the learned corrections, the widget feed |
  | `/api/video`, `/api/camtimes` | resort extras |
  | `/api/om/*` | an Open-Meteo cache |
  | `/photo/{z}/{x}/{y}.jpg` | aerial photo at zooms 15–17 |
- `tools/terrain_colorado.py`: AutoATES-method terrain class and runout tiles (`tiles/runout/`), tour lines and stats (`data/tours.geojson` from `tools/tours.json`), and NHD streams. It runs for two regions, Cameron Pass and Rabbit Ears / Buffalo Pass / Steamboat. Needs `tools/requirements.txt`. After rebuilding `tiles/`, bump `TERRAIN` in `sw.js`.
- `tools/calibrate.py <point>`: measures each model's corrections at a point's SNOTEL and writes `data/<point>_calibration.json`.
- `tools/resort_relief.py`: the relief pictures behind the cards (`img/relief/`).
- `tools/review_resorts.mjs`, `tools/backfill_scorecard.mjs`: replay past forecasts with the site's own code.
- `sw.js`, `manifest.webmanifest`, `icon-*.png`: the add-to-home-screen app and offline shell.
- `lib/`: MapLibre GL JS 5.24.0 (BSD-3 licence alongside).

## Data rule

No invented data. Every number comes from one of these sources:

| Data | Source |
|---|---|
| Elevation, slope, aspect, route stats | AWS Terrain Tiles (Terrarium; USGS 3DEP), calculated in the browser |
| Basemaps | USGS The National Map: Topo and Imagery Only to zoom 16; USGS NAIP Plus past that, drawn by the Worker |
| Terrain class (ATES) and runout reach | AutoATES v2.0 method and default thresholds (Toft et al. 2024), simplified; USFS/NLCD Tree Canopy Cover 2025. Not validated for Colorado |
| Avalanche paths | None mapped: Colorado has no statewide public path inventory, so the slide-path layer and route row are off |
| Treeline bands (rose, route rows) | Read off the terrain data: Cameron Pass mean canopy holds near 40% to 10,750 ft and thins under 10% by 11,500 ft (USFS/NLCD canopy over 3DEP, 250 ft bins), so below <10,750′, near 10,750–11,500′, above >11,500′ |
| Avalanche danger, forecast areas, history | Colorado Avalanche Information Center via the avalanche.org public API (map-layer/CAIC by day, products). CAIC regroups its zones into areas daily, so the area holding a point is found again each day |
| Avalanche videos | CAIC's YouTube channel (@CoAvalancheInfoCenter) |
| Ridgetop wind | Storm Peak Laboratory (NWS station STORM, 10,531 ft) for Steamboat, Rabbit Ears and Buffalo Pass; Cameron Pass (CACMP, 10,574 ft) from CAIC's station API, as NWS returns no observations for it |
| Red-flag thresholds | avalanche.org "Loading / Loading Rate" (12" new snow or 1" water in 24 h); Avalanche Canada glossary, wind transport (≈15 mph+) |
| Forecast points | Steamboat: on its OpenStreetMap ski-area outline (way 530998526) halfway between base and peak, 8,737 ft. Cameron Pass: parking lot, OSM node 1623239080, 10,276 ft. Rabbit Ears: Walton Creek Trailhead, OSM way 380292891, 9,506 ft |
| Base, peak, opening day | Steamboat's fact sheet (6,900 / 10,568 ft); Steamboat Pilot & Today (opened Nov 27, 2026) |
| SNOTEL (observed snow, corrections) | Dry Lake 457 (Steamboat), Joe Wright 551 (Cameron Pass), Rabbit Ears 709 (Rabbit Ears Pass): NRCS AWDB |
| Resort forecast models | Open-Meteo forecast and ensemble APIs (NBM, ECMWF, GFS, GEM; ECMWF and GFS ensembles) |
| Correction factors | Open-Meteo Previous Runs vs each point's SNOTEL, winters 2024–25 and 2025–26 (`data/<point>_calibration.json`) |
| Snow per inch of water | Rain/snow split from 32°F (all snow) to 37.4°F (all rain), Jennings et al. 2018, and the Kuchera ratio. The Utah original's measured ratio table was Alta-specific and isn't used |
| Snow level, NWS snow, alerts, discussion | NWS api.weather.gov grid cells: Steamboat GJT 163,159; Rabbit Ears GJT 166,155; Cameron Pass BOU 34,99 |
| Live cams | Steamboat's seven YouTube live streams (steamboat.com/the-mountain/live-cams), in YouTube's player |
| Resort card backgrounds | Shaded relief from AWS Terrain Tiles, zoom 13 around each point (`tools/resort_relief.py`) |
| Tour endpoints | OpenStreetMap (© OpenStreetMap contributors, ODbL), ids in `tools/tours.json`. Lines are computed (least-cost path over slope, ATES class), not surveyed |
| Tour notes | Paraphrased and linked: Front Range Ski Mountaineering, Colorado Mountain Club, onX guides, USFS (Canyon Lakes and Hahns Peak/Bears Ears districts), Powder Project, Hiking Project, 5280, SummitPost, Steamboat Chamber |
| Avalanche deaths near a tour | None listed yet (`data/avalanche_deaths.json` is empty): no data, not no deaths. See CAIC's accident reports |
| Streams (terrain traps) | USGS National Hydrography Dataset, large-scale flowlines |
| Route-planning rules of thumb | Cody Townsend's route-planning talk: vertical ÷ hourly pace, overhead hazard time, creek-bed traps, low-angle terrain (~20–25°) with nothing above on high-danger days |
| Recorded tours | Your phone's GPS while the app is open; kept only on the phone |

The forecast method is described in the comments of `forecast-data.js`; it is the Utah original's, with Kuchera in place of Alta's measured snow ratio.

## Known gaps

- **Rabbit Ears Peak and the Buffalo Pass tours** have no sourced winter skin route. Their lines show the approach only, and each card says so. Buffalo Pass is largely snowmobile terrain.
- **Temperature spread** (`TEMP_SPREAD_F`) was measured in Utah and hasn't been re-measured here.
- **No trail map** for Steamboat: its site blocks automated reads.

## Deploy your own

```bash
npx wrangler@4 kv namespace create SCORE      # put the id it prints into wrangler.jsonc
npx wrangler@4 secret put RUN_KEY             # any long random string; guards POST /api/run
npx wrangler@4 deploy
```

The nightly job runs at 12:30 UTC; `POST /api/run` with the `x-run-key` header runs it by hand. `.assetsignore` keeps the Worker, tools and git files off the public site.

## Hosting on AWS

The live site runs on AWS (account `972624194391`, `us-east-1`), managed from [aws/](aws/) with the Pulumi
Automation API through `yarn` scripts, as in the owner's other sites. The worker runs unchanged:
[aws/lambda/handler.mjs](aws/lambda/handler.mjs) wraps it in a Lambda and stands in for the Cloudflare pieces.

| Piece | What |
|---|---|
| Site | Private S3 bucket `north-colorado-bc-atlas-site-…` behind CloudFront (origin access control); `/resorts` → `resorts.html` by a CloudFront Function |
| `/api/*`, `/photo/*`, `/sw.js` | Lambda `north-colorado-bc-atlas` (Node 22) through a function URL only CloudFront can call; GET only, so `/api/run` can't be reached |
| KV (`SCORE`) | Objects under `kv/` in the private, versioned bucket `north-colorado-bc-atlas-data-…` |
| Nightly run | EventBridge `cron(30 12 * * ? *)` invokes the Lambda |
| DNS / TLS | ACM certificate and A/AAAA aliases for the subdomain in the `johnnyhonda.com` Route 53 zone; no other record in the zone is touched |

```bash
cd aws && corepack enable && yarn install
yarn preview        # what a deploy would change
yarn deploy         # infrastructure, then upload changed site files and clear the CDN cache
yarn nightly        # run the nightly job now and print its report
yarn logs --follow  # the Lambda's logs
yarn teardown       # take the site offline; both buckets are kept
```

Deploys run only from the owner's machine: AWS credentials come from the local `johnnyhonda` profile and the
Pulumi token from `aws/.env` (git-ignored). There is no CI workflow, no deploy role and no stored credential in
this repo, so a clone or fork can't publish to that account. Site files are read from disk, so the git-ignored
`logos/` folder (logos and supplied photos) is published from the local copy.

## License

The code is MIT licensed (`LICENSE`). MapLibre GL JS in `lib/` keeps its own BSD-3 licence. The files in `data/` and `tiles/` are derived from the sources above and stay under those sources' terms, including OpenStreetMap data (© OpenStreetMap contributors, ODbL). Tour notes paraphrase and link the pages they came from. Resort logos are trademarks, so they aren't in the repo: `logos/` is git-ignored. Save Steamboat's logo as `logos/steamboat.png` and it shows on the Snowfall card, the forecast page and the map marker; without it the app shows initials. Cameron Pass uses the CAIC emblem (`logos/caic.png`) and a supplied photo behind its card (`logos/cameron-pass-bg.jpg`, © Front Range Ski Mountaineering); the card falls back to the shaded relief when the photo is missing.

This is a planning aid, not an avalanche forecast. Check the [Colorado Avalanche Information Center](https://avalanche.state.co.us/) and make your own decisions in the field.
