"""Measure how each weather model misses at one resort, for forecasts made 1 to 7 days ahead.

Three corrections, all against the resort's SNOTEL from data/resorts.json (Steamboat: Dry Lake, 457:CO:SNTL):
  1. Precipitation: observed ÷ forecast water, per model and lead day.
  2. Storm direction: how that ratio changes with the 700 mb wind direction (NW, W, SW, other),
     per model, shrunk toward 1 when a direction has few wet days.
  3. Temperature: mean observed − forecast °F, per model, calendar month and 3-hour block of the
     day (local standard time), from 1-day-ahead forecasts over every month in the archive. The bias swings with the
     season (4–6°F on winter nights, 0–2°F in fall), so a winter-only number made fall lows worse.
     The forecast averages this with a rolling 14-day bias the nightly worker measures.

Forecasts come from Open-Meteo's Previous Runs archive (what each model said N days before);
past 700 mb wind direction from Open-Meteo's archived short-range GFS. Wind can't be calibrated
here (SNOTELs don't measure wind); for Steamboat the nightly worker learns it from Storm Peak (STORM) instead.
Writes data/<resort>_calibration.json.

Run: python3 -I tools/calibrate.py steamboat    (or cameron-pass, rabbit-ears)
"""
import json, math, sys, time, urllib.request, datetime as dt, pathlib
from collections import defaultdict

ROOT = pathlib.Path(__file__).resolve().parent.parent
RESORT = next(r for r in json.loads((ROOT / 'data' / 'resorts.json').read_text())['resorts']
              if r['id'] == (sys.argv[1] if len(sys.argv) > 1 else 'steamboat'))
FT = 0.3048
FC_LAT, FC_LON, FC_ELEV_M = RESORT['point']['lat'], RESORT['point']['lon'], round(RESORT['point']['ft'] * FT)
SN = RESORT['snotel']
ST_LAT, ST_LON, ST_ELEV_M = SN['lat'], SN['lon'], round(SN['ft'] * FT)
STATION = SN['triplet']
MODELS = ['ncep_nbm_conus', 'ecmwf_ifs025', 'gfs_global', 'gem_seamless']
LEADS = range(1, 8)
# Winter months only, when precipitation is mostly snow. The Previous Runs archive starts in 2024.
SEASONS = [('2024-11-15', '2025-04-15'), ('2025-11-15', '2026-04-15')]
# SNOTEL reports in local standard time all year: MST in Colorado
ZONE, STD_H = {'America/Denver': ('MST', -7), 'America/Los_Angeles': ('PST', -8)}[RESORT.get('tz', 'America/Denver')]
STD = dt.timedelta(hours=STD_H)
TEMP_START = dt.date(2024, 3, 1)  # Previous Runs archive start, near enough
SHRINK_DAYS = 15              # a direction needs about this many wet days before its multiplier counts fully


def get(url, tries=5):
    for k in range(tries):
        try:
            req = urllib.request.Request(url, headers={'User-Agent': 'north-colorado-bc-atlas'})
            with urllib.request.urlopen(req, timeout=300) as r:
                return json.load(r)
        except Exception:
            if k == tries - 1:
                raise
            time.sleep(5 * (k + 1))


def snotel(element, duration, start, end):
    d = get(f'https://wcc.sc.egov.usda.gov/awdbRestApi/services/v1/data?stationTriplets={STATION}'
            f'&elements={element}&duration={duration}&beginDate={start}&endDate={end}')
    return [(v['date'], v.get('value')) for v in d[0]['data'][0]['values']]


def observed_water(start, end):
    """Daily water (in) from the accumulated-precipitation gauge, by local standard-time date."""
    s = (dt.date.fromisoformat(start) - dt.timedelta(days=1)).isoformat()
    vals = [(d[:10], v) for d, v in snotel('PREC', 'DAILY', s, end)]
    out = {}
    for (_, a), (d1, b) in zip(vals, vals[1:]):
        if a is not None and b is not None and 0 <= b - a < 6:  # drop gauge resets and spikes
            out[d1] = b - a
    return out


def observed_temps(start, end):
    """Hourly °F keyed by UTC hour 'YYYY-MM-DDTHH:00', with sensor glitches dropped."""
    out, prev = {}, None
    for d, v in snotel('TOBS', 'HOURLY', f'{start}%2000:00', f'{end}%2023:00'):  # USDA errors on long hourly ranges; keep spans to ~2 months
        if v is None or not -40 < v < 85 or (prev is not None and abs(v - prev) > 15):
            prev = v if v is not None else prev
            continue
        prev = v
        utc = dt.datetime.fromisoformat(d) - STD
        out[utc.strftime('%Y-%m-%dT%H:00')] = v
    return out


def previous_runs(lat, lon, elev, var, start, end, unit=''):
    hourly = [f'{var}_previous_day{n}' for n in LEADS]
    d = get('https://previous-runs-api.open-meteo.com/v1/forecast'
            f'?latitude={lat}&longitude={lon}&elevation={elev}&start_date={start}&end_date={end}'
            f'&hourly={",".join(hourly)}&models={",".join(MODELS)}{unit}&timezone=GMT')
    return d['hourly']


def std_date(utc_key):
    return (dt.datetime.fromisoformat(utc_key) + STD).date().isoformat()


def flow_by_day(start, end):
    """Speed-weighted mean 700 mb wind direction per local standard-time day, from archived short-range GFS."""
    d = get('https://historical-forecast-api.open-meteo.com/v1/forecast'
            f'?latitude={FC_LAT}&longitude={FC_LON}&start_date={start}&end_date={end}'
            '&hourly=wind_direction_700hPa,wind_speed_700hPa&models=gfs_global&timezone=GMT')
    h = d['hourly']
    acc = defaultdict(lambda: [0.0, 0.0])
    for t, wd, ws in zip(h['time'], h['wind_direction_700hPa'], h['wind_speed_700hPa']):
        if wd is None or ws is None:
            continue
        a = acc[std_date(t)]
        a[0] += ws * math.sin(math.radians(wd)); a[1] += ws * math.cos(math.radians(wd))
    return {day: (math.degrees(math.atan2(x, y)) + 360) % 360 for day, (x, y) in acc.items()}


def sector(deg):
    """Storm flow by 700 mb wind direction: NW, W, SW (the usual prefrontal flows) and other."""
    if deg >= 285 or deg < 15: return 'NW'
    if deg >= 225: return 'W'
    if deg >= 135: return 'SW'
    return 'other'


# ---------- gather ----------
water_pairs = {m: {n: [] for n in LEADS} for m in MODELS}   # (date, observed, forecast)
flow = {}
observed_total = 0.0
for start, end in SEASONS:
    obs = observed_water(start, end)
    observed_total += sum(obs.values())
    flow.update(flow_by_day(start, end))

    h = previous_runs(FC_LAT, FC_LON, FC_ELEV_M, 'precipitation', start, end, '&precipitation_unit=inch')
    for m in MODELS:
        for n in LEADS:
            daily, seen = defaultdict(float), defaultdict(int)
            for t, v in zip(h['time'], h[f'precipitation_previous_day{n}_{m}']):
                if v is not None:
                    daily[std_date(t)] += v; seen[std_date(t)] += 1
            for day, o in obs.items():
                if seen.get(day) == 24:
                    water_pairs[m][n].append((day, o, daily[day]))

    print(start, 'done')

# ---------- precipitation by lead ----------
factors, mae, totals = {}, {}, {}
for m in MODELS:
    factors[m], mae[m], totals[m] = {}, {}, {}
    for n in LEADS:
        p = water_pairs[m][n]
        o = sum(x for _, x, _ in p); f = sum(y for _, _, y in p)
        k = o / f if f else 1.0
        factors[m][n] = round(k, 3)
        mae[m][n] = round(sum(abs(x - y * k) for _, x, y in p) / len(p), 3) if p else None
        totals[m][n] = {'observed': round(o, 2), 'forecast': round(f, 2), 'days': len(p)}

weights = {}
for n in LEADS:
    inv = {m: 1 / mae[m][n] for m in MODELS if mae[m][n]}
    s = sum(inv.values())
    for m in MODELS:
        weights.setdefault(m, {})[n] = round(inv.get(m, 0) / s, 3)

# ---------- storm direction ----------
# Pool leads 1–3 (enough wet days, before skill drops off) and compare each direction's
# observed ÷ forecast ratio with the model's overall ratio.
direction, direction_detail = {}, {}
for m in MODELS:
    pooled = [p for n in (1, 2, 3) for p in water_pairs[m][n] if p[0] in flow]
    o_all = sum(x for _, x, _ in pooled); f_all = sum(y for _, _, y in pooled)
    base = o_all / f_all
    direction[m], direction_detail[m] = {}, {}
    for s in ('NW', 'W', 'SW', 'other'):
        ps = [p for p in pooled if sector(flow[p[0]]) == s]
        o = sum(x for _, x, _ in ps); f = sum(y for _, _, y in ps)
        wet = len({d for d, x, _ in ps if x >= 0.1}) / 3  # pooled over 3 leads
        raw = (o / f) / base if f > 0.3 else 1.0
        shrunk = 1 + (raw - 1) * wet / (wet + SHRINK_DAYS)
        direction[m][s] = round(shrunk, 3)
        direction_detail[m][s] = {'raw': round(raw, 3), 'wet_days': round(wet), 'observed_in': round(o / 3, 2)}

# ---------- temperature ----------
# Every month in the archive, in ~2-month chunks (USDA's hourly endpoint errors on long ranges)
temp_err = {m: defaultdict(list) for m in MODELS}   # (month, 3-hour block) -> observed − forecast
# Storm hours (the model has 0.01"+ that hour), November to April: the sensor reads closer to the
# models while it snows than on clear nights, and those are the hours that decide rain or snow
wet_err = {m: [] for m in MODELS}                     # (month, block, observed − forecast)
WET_MONTHS = {11, 12, 1, 2, 3, 4}
# Leave out the last 45 days: the rolling correction covers recent weeks, and it keeps the scorecard's
# reconstructed days (tools/backfill_scorecard.mjs) out of the data they're tested against
a, last = TEMP_START, dt.date.today() - dt.timedelta(days=45)
while a <= last:
    b = min(a + dt.timedelta(days=60), last)
    tobs = observed_temps(a.isoformat(), b.isoformat())
    h = previous_runs(ST_LAT, ST_LON, ST_ELEV_M, 'temperature_2m', a.isoformat(), b.isoformat(), '&temperature_unit=fahrenheit')
    hp = get('https://previous-runs-api.open-meteo.com/v1/forecast'
             f'?latitude={ST_LAT}&longitude={ST_LON}&elevation={ST_ELEV_M}&start_date={a}&end_date={b}'
             f'&hourly=precipitation_previous_day1&models={",".join(MODELS)}&precipitation_unit=inch&timezone=GMT')['hourly']
    for i, t in enumerate(h['time']):
        o = tobs.get(t)
        if o is None:
            continue
        local = dt.datetime.fromisoformat(t) + STD
        for m in MODELS:
            f = h[f'temperature_2m_previous_day1_{m}'][i]
            if f is not None:
                temp_err[m][(local.month, local.hour // 3)].append(o - f)
                p = hp[f'precipitation_previous_day1_{m}'][i]
                if p is not None and p >= 0.01 and local.month in WET_MONTHS:
                    wet_err[m].append((local.month, local.hour // 3, o - f))
    a = b + dt.timedelta(days=1)
print('temperature done')
temp_bias, temp_mae = {}, {}
for m in MODELS:
    temp_bias[m] = {str(mo): [round(sum(e) / len(e), 2) if (e := temp_err[m][(mo, blk)]) else 0.0 for blk in range(8)] for mo in range(1, 13)}
    allE = [x for e in temp_err[m].values() for x in e]
    after = [x - temp_bias[m][str(mo)][blk] for (mo, blk), e in temp_err[m].items() for x in e]
    temp_mae[m] = {'before': round(sum(map(abs, allE)) / len(allE), 2), 'after': round(sum(map(abs, after)) / len(after), 2), 'hours': len(allE)}
# What's left after the month table in storm hours: added on top of it whenever the model has precipitation
wet_adjust = {}
for m in MODELS:
    left = [e - temp_bias[m][str(mo)][blk] for mo, blk, e in wet_err[m]]
    wet_adjust[m] = {'adjust': round(sum(left) / len(left), 2) if len(left) >= 50 else 0.0, 'hours': len(left)}

out = {
    'what': f"How each model misses at {RESORT['name']}, per lead day (forecast made N days ahead).",
    'observed': f"NRCS SNOTEL {STATION} ({SN['name']}, {SN['ft']:,.0f} ft): daily accumulated precipitation (differenced) and hourly air temperature",
    'forecast': f"Open-Meteo Previous Runs API; precipitation at {FC_LAT}, {FC_LON}, {FC_ELEV_M:,} m; temperature at the {SN['name']} SNOTEL site, {ST_ELEV_M:,} m",
    'flow': 'Daily speed-weighted 700 mb wind direction from Open-Meteo archived short-range GFS',
    'seasons': [f'{a} to {b}' for a, b in SEASONS],
    'observed_in': round(observed_total, 2),
    'generated': dt.date.today().isoformat(),
    'factors': factors,
    'daily_mae_in': mae,
    'blend_weights': weights,
    'totals': totals,
    'direction_sectors': {'NW': '285°–15°', 'W': '225°–285°', 'SW': '135°–225°', 'other': '15°–135°'},
    'direction_multipliers': direction,
    'direction_detail': direction_detail,
    'temperature_bias_month_3h': temp_bias,
    'temperature_bias_note': f"observed − forecast °F by calendar month and 3-hour {ZONE} block (0 = midnight–3 am), 1-day-ahead forecasts at the {SN['name']} SNOTEL, all months from 2024-03 to 45 days before generation",
    'temperature_mae_f': temp_mae,
    'temperature_wet_adjust': wet_adjust,
    'temperature_wet_note': 'mean observed − (forecast + month table) °F in November–April hours when the model forecast 0.01"+ of precipitation; added to the correction in those hours',
}
path = ROOT / 'data' / f"{RESORT['id']}_calibration.json"
path.write_text(json.dumps(out, indent=2) + '\n')
for m in MODELS:
    print(f'{m:16}', ' '.join(f'd{n}:×{factors[m][n]:.2f}' for n in LEADS))
    print(' ' * 17 + 'flow ' + ' '.join(f'{s}:×{direction[m][s]:.2f}(raw {direction_detail[m][s]["raw"]:.2f}, {direction_detail[m][s]["wet_days"]}d)' for s in direction[m]))
    print(' ' * 17 + 'temp Jan ' + ' '.join(f'{v:+.1f}' for v in temp_bias[m]['1']) + ' | Oct ' + ' '.join(f'{v:+.1f}' for v in temp_bias[m]['10'])
          + f'  MAE {temp_mae[m]["before"]}→{temp_mae[m]["after"]}  storm hours {wet_adjust[m]["adjust"]:+.1f} ({wet_adjust[m]["hours"]} h)')
