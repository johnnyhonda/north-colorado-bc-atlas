// Avalanche sheet on the backcountry map: today's CAIC rating where you're looking (the forecast point
// nearest the map's centre: Cameron Pass, Rabbit Ears Pass or Steamboat), split below, near and above
// treeline, the last 8 days, four numbers that are red flags when they cross avalanche.org's lines, the
// link to the full CAIC forecast, and CAIC's own YouTube videos.
//
// Sources: danger and history from the Colorado Avalanche Information Center via /api/avalanche
// (avalanche.org public API). New snow: the point's SNOTEL, the latest day's rise in depth. Wind: the
// nearest ridgetop station (Storm Peak or Cameron Pass), hours at FLAGS.windMph+ saved nightly by the
// worker. Today's snow and high: the point's forecast blend (forecast-data.js), 6 pm-6 pm. Thresholds
// and their sources: avalanche.js.

// First sentence of the travel advice on the North American Public Avalanche Danger Scale (avalanche.org)
const TRAVEL_ADVICE = [
  null,
  'Generally safe avalanche conditions.',
  'Heightened avalanche conditions on specific terrain features.',
  'Dangerous avalanche conditions.',
  'Very dangerous avalanche conditions.',
  'Avoid all avalanche terrain.',
];
// CAIC's YouTube channel (@CoAvalancheInfoCenter, id UCz2VhmQlzxguoBCz3j36D5w); UU… is its uploads
// playlist (the id with UC swapped for UU)
const CAIC_YOUTUBE = 'https://www.youtube.com/@CoAvalancheInfoCenter';
const CAIC_UPLOADS = 'UUz2VhmQlzxguoBCz3j36D5w';

const risk = { pt: null, avy: null, avyErr: null, fc: null };
const BAND_LABEL = { above: 'Above treeline', near: 'Near treeline', below: 'Below treeline' };

// Forecast points (data/resorts.json: Steamboat and the two passes). The map's marker for each, the
// route checks and this sheet use the point nearest where you're looking. With no signal it's the last
// saved forecast (up to SAVED_MAX_H old).
const fcPromises = {};
function pointForecast(id) {
  let saved = null;
  const use = raw => { try { return { raw, b: build(raw) }; } catch (e) { if (saved && raw !== saved) return use(saved); throw e; } };
  fcPromises[id] ||= fetchAll(false, id, s => { saved = s; })
    .catch(e => { if (saved) return saved; throw e; })
    .then(use)
    .catch(e => { delete fcPromises[id]; throw e; });
  return fcPromises[id];
}
globalThis.pointForecast = pointForecast;
async function pointToday(id) {
  try {
    const { b } = await pointForecast(id);
    const p = b.periods.find(x => x.isDay && x.date === b.today) || b.periods.find(x => x.isDay);
    return { highF: p?.tempF ?? null, fz: p?.fz ?? null, snow: b.days[0]?.snow ?? 0 };
  } catch { return null; }
}
globalThis.pointToday = pointToday;
let POINTS = null;
const pointsReady = loadResorts().then(rs => { POINTS = rs; return rs; }).catch(() => null);
// The forecast point nearest [lon, lat], or null before data/resorts.json has loaded
function nearestPoint(ll) {
  if (!POINTS?.length || !ll) return null;
  const d = r => ((r.point.lon - ll[0]) * Math.cos(ll[1] * Math.PI / 180)) ** 2 + (r.point.lat - ll[1]) ** 2;
  return POINTS.reduce((a, r) => d(r) < d(a) ? r : a);
}
globalThis.nearestPoint = nearestPoint;

// Today's forecast: snow, water, rain (water not falling as snow) and the daytime high
function forecastToday(b) {
  const d = b.days[0];
  if (!d) return null;
  const hs = b.allHours.filter(h => skiDay(h.t) === d.date);
  const rain = hs.reduce((s, h) => s + (h.water || 0) * (1 - (h.frac ?? 1)), 0);
  const day = b.periods.find(p => p.isDay && p.date === d.date);
  return { snow: d.snow ?? 0, water: d.water ?? 0, rain, high: day?.tempF ?? null };
}

const $r = id => document.getElementById(id);
const escR = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const compass8 = deg => deg == null ? '' : ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(deg / 45) % 8];
const chipStyle = lvl => { const g = DANGER[lvl]; return g ? `background:${g.color};color:${g.ink}${g.border ? `;box-shadow:inset 0 0 0 2px ${g.border}` : ''}` : ''; };

// The forecast point nearest the map's centre; the sheet follows it as you move between areas
async function loadRisk() {
  await pointsReady;
  const c = typeof map !== 'undefined' ? map.getCenter() : null;
  const pt = nearestPoint(c ? [c.lng, c.lat] : null);
  if (!pt || pt.id === risk.pt?.id) return;
  risk.pt = pt; risk.fc = null;
  const q = { id: pt.id, lat: pt.point.lat, lon: pt.point.lon };
  // The last saved rating draws at once, and stays when there's no signal to fetch today's
  risk.avy = savedAvalanche(q); risk.avyErr = null;
  paintButton();
  renderRisk();
  try { const a = await fetchAvalanche(q); if (risk.pt === pt) risk.avy = a; } catch (e) { if (risk.pt === pt) risk.avyErr = e.message; }
  try { const f = await pointForecast(pt.id); if (risk.pt === pt) risk.fc = f; } catch { /* no forecast: its tiles are left off */ }
  if (risk.pt !== pt) return;
  paintButton();
  renderRisk();
}
if (typeof map !== 'undefined') map.on('moveend', () => loadRisk());

function paintButton() {
  const el = $r('avy-level');
  const lvl = risk.avy?.zone?.level;
  el.classList.toggle('stale', avyExpired(risk.avy));
  if (DANGER[lvl]) { el.textContent = `${lvl} ${DANGER[lvl].name}`; el.style.cssText = chipStyle(lvl); }
  else { el.textContent = risk.avyErr ? 'Offline' : 'No rating'; el.style.cssText = ''; }
}

function renderRisk() {
  const body = $r('avy-body');
  if (!body || $r('avy-sheet').hidden) return;
  const z = risk.avy?.zone, lvl = z?.level, g = DANGER[lvl], old = avyExpired(risk.avy);
  let h = g
    ? `<div class="avy-hero${old ? ' stale' : ''}" style="${chipStyle(lvl)}"><span class="avy-num">${lvl}</span><span class="avy-name">${g.name}</span><span class="avy-adv">${TRAVEL_ADVICE[lvl]}</span></div>`
    : `<div class="avy-hero none"><span class="avy-num">–</span><span class="avy-name">${risk.avyErr ? 'Offline' : 'No rating'}</span><span class="avy-adv">${escR(risk.pt?.name || 'CAIC')}</span></div>`;
  const zl = $r('avy-zone');
  if (zl) zl.textContent = `CAIC · ${z?.name && z.name !== 'CAIC' ? z.name + ' · ' : ''}${risk.pt?.name || ''}`;
  // a saved copy (no signal): when it was saved, or the day it was for once that's over
  const at = risk.avy?.savedAt;
  if (at && g) {
    const t = new Date(at), today = new Date().toDateString() === t.toDateString();
    const when = `${today ? '' : t.toLocaleDateString([], { weekday: 'short' }) + ' '}${t.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
    const day = z.start ? new Date(Date.parse(/[Z+]/.test(z.start.slice(10)) ? z.start : z.start + 'Z')).toLocaleDateString([], { weekday: 'short' }) : '';
    h += `<div class="avy-saved${old ? ' old' : ''}">${ICON.wifiOff}<b>${old ? `${day}'s rating · expired` : `Saved ${when}`}</b></div>`;
  }
  if (z?.warning) h += `<div class="avy-warn">${ICON.alert}<b>Avalanche warning</b></div>`;
  // CAIC's three ratings, highest band first
  if (z?.bands) h += `<div class="avy-bands">${['above', 'near', 'below'].map(k => {
    const v = z.bands[k], gb = DANGER[v];
    return `<div><i style="${chipStyle(v)}">${v ?? '–'}</i><span>${BAND_LABEL[k]}</span><b>${gb ? gb.name : '–'}</b></div>`;
  }).join('')}</div>`;

  const hist = (risk.avy?.history || []).slice(-7);
  if (hist.length) h += `<div class="avy-week">${hist.map((d, i) => `<div class="${i === hist.length - 1 ? 'today' : ''}"><i style="${chipStyle(d.rating)}">${d.rating ?? '–'}</i><span>${dow(d.date).slice(0, 2)}</span></div>`).join('')}</div>`;

  // four numbers, orange when they cross the red-flag line
  const tile = (hot, v, label) => `<div class="avy-stat${hot ? ' hot' : ''}"><b>${v}</b><span>${label}</span></div>`;
  const last = snotelDaily(risk.fc?.raw?.data?.snotel).at(-1);
  const w = [...(risk.avy?.wind || [])].reverse().find(x => x.hours > 0);
  const f0 = risk.fc ? forecastToday(risk.fc.b) : null;
  const tiles = [
    last ? tile(last.gain >= FLAGS.newSnowIn || last.water >= FLAGS.waterIn, `${last.gain}"`, 'New snow 24 h') : '',
    w ? tile(w.loadingHours >= 3, `${w.loadingHours} h${w.loadingHours && w.loadingDir != null ? ` <small>${compass8(w.loadingDir)}</small>` : ''}`, `Wind ${FLAGS.windMph}+ mph`) : '',
    f0 ? tile(f0.snow >= FLAGS.newSnowIn || f0.water >= FLAGS.waterIn, `${Math.round(f0.snow)}"`, 'Snow today') : '',
    f0 && f0.rain >= 0.05 ? tile(true, `${f0.rain.toFixed(2)}"`, 'Rain today')
      : f0 ? tile(f0.high != null && f0.high > 32, f0.high == null ? '–' : `${Math.round(f0.high)}°`, 'High today') : '',
  ].join('');
  if (tiles) h += `<div class="avy-stats">${tiles}</div>`;

  h += `<a class="cta primary" href="${escR(z?.link || CAIC_HOME)}" target="_blank" rel="noopener">Full CAIC forecast ${ICON.external}</a>`;
  // A toggle: on shows low-angle terrain; off goes back to the shading that was on before (Off if it was already Low-angle)
  const safeOn = state.mode === 'safe';
  h += `<button class="cta" data-act="safe" aria-pressed="${safeOn}">${ICON.mountain}${safeOn ? 'Hide low-angle terrain' : 'Low-angle terrain'}</button>`;
  body.innerHTML = h;
  body.querySelectorAll('[data-act]').forEach(b => b.onclick = () => {
    closeAvalanche();
    if (b.dataset.act !== 'safe') return;
    if (state.mode === 'safe') { setMode(modeBeforeSafe && modeBeforeSafe !== 'safe' ? modeBeforeSafe : 'none'); return; }
    modeBeforeSafe = state.mode;
    setMode('safe');
    if (map.getZoom() < 12) map.easeTo({ zoom: 12.5 });
  });
}

let modeBeforeSafe = null;

// CAIC's latest videos, in YouTube's own player; built the first time the sheet opens
function loadVideos() {
  const box = $r('uac-yt');
  if (!box || box.firstChild) return;
  // No signal: no player (it would be a blank box) until the signal's back
  const sec = box.closest('.avy-video');
  if (navigator.onLine === false) {
    sec.hidden = true;
    if (!sec.dataset.wait) { sec.dataset.wait = '1'; addEventListener('online', () => { delete sec.dataset.wait; sec.hidden = false; loadVideos(); }, { once: true }); }
    return;
  }
  const f = document.createElement('iframe');
  f.src = `https://www.youtube-nocookie.com/embed/videoseries?list=${CAIC_UPLOADS}&playsinline=1&rel=0`;
  f.title = 'Colorado Avalanche Information Center videos';
  f.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen';
  f.allowFullscreen = true;
  f.loading = 'lazy';
  box.appendChild(f);
}

function openAvalanche() {
  loadRisk();
  $r('avy-sheet').hidden = false;
  document.documentElement.classList.add('avy-open');
  renderRisk();
  loadVideos();
  $r('avy-close').focus();
}
function closeAvalanche() {
  $r('avy-sheet').hidden = true;
  document.documentElement.classList.remove('avy-open');
  if (location.hash === '#avalanche') history.replaceState(null, '', location.pathname);
  $r('avy-btn').focus();
}
globalThis.openAvalanche = openAvalanche;

$r('avy-btn').onclick = openAvalanche;
$r('avy-close').onclick = closeAvalanche;
$r('avy-sheet').addEventListener('click', e => { if (e.target.id === 'avy-sheet') closeAvalanche(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$r('avy-sheet').hidden) closeAvalanche(); });
$r('uac-yt-link').href = CAIC_YOUTUBE;
loadRisk();
if (location.hash === '#avalanche') openAvalanche();
