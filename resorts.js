// Snowfall: one card per forecast point, grouped Resort (Steamboat) then Backcountry (the passes), each with the same next 15 days as its
// forecast page (snowbars.js), what fell before today off to the left, and its mountains in shaded
// relief behind (img/relief, tools/resort_relief.py). A card with a 6"+ day in the next 5 glows orange
// and its 6"+ days snow. Starred resorts sort to the top; each card opens that resort's full forecast
// (forecast?r=<id>). Data and maths come from forecast-data.js.
const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ft = v => Math.round(v).toLocaleString('en-US');

const FAV_KEY = 'wbca.favResorts';
const favs = () => { try { return JSON.parse(localStorage.getItem(FAV_KEY)) || []; } catch { return []; } };
const setFavs = f => { try { localStorage.setItem(FAV_KEY, JSON.stringify(f)); } catch { /* private mode: stars just don't stick */ } };

let resorts = [];
const got = {};   // id -> { raw, b } or { error }

const order = () => {
  const f = favs();
  return [...resorts].sort((a, b) => (f.includes(b.id) - f.includes(a.id)) || resorts.indexOf(a) - resorts.indexOf(b));
};
const shortDate = d => new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

function cardBody(r) {
  const x = got[r.id];
  if (!x) return '<div class="rc-wait" aria-busy="true"><div class="skeleton" style="height:200px"></div></div>';
  if (x.error) return `<div class="banner warn rc-wait">${ICON.alert}<div><b>Forecast unavailable</b>${esc(x.error)}</div></div>`;
  return next15(x.b, pastDays(x.raw, x.b), { stacked: true });
}
const powSoon = r => got[r.id]?.b?.days.slice(0, 5).some(d => (d.snow ?? 0) >= POWDER_IN - 0.5);

function render() {
  const f = favs(), today = localKey(new Date()).slice(0, 10);
  // A card redrawn when its forecast arrives keeps where its strip was swiped to
  const at = {};
  $('list').querySelectorAll('.st-scroll.has-past[data-opened]').forEach(s => { at[s.closest('.rcard').dataset.id] = s.scrollLeft; });
  // Resort first, then Backcountry: the passes are forecast points for touring, not ski areas
  const card = r => {
    const star = f.includes(r.id);
    const opening = r.kind === 'pass' ? '' : !r.opening ? 'Opening TBA' : r.opening > today ? `Opens ${shortDate(r.opening)}` : '';
    return `<article class="rcard nx${powSoon(r) ? ' pow' : ''}${r.background ? ' photo' : ''}" data-id="${r.id}" style="--relief:${r.background ? `url('${esc(r.background)}'), ` : ''}url('img/relief/${r.id}.jpg')">
      <a class="rc-link" href="forecast?r=${r.id}" aria-label="${esc(r.name)} full forecast"></a>
      <header>
        ${resortBadge(r)}
        <div class="rc-name"><div class="rc-title"><h2>${esc(r.name)}</h2>${opening ? `<span class="pill warn">${opening}</span>` : ''}</div><p>${ft(r.point.ft)} ft · ${esc(r.canyon)}</p></div>
        <button class="icon-btn star${star ? ' on' : ''}" data-star="${r.id}" aria-pressed="${star}" aria-label="${star ? 'Unstar' : 'Star'} ${esc(r.name)}">${ICON.star}</button>
      </header>
      ${cardBody(r)}
    </article>`;
  };
  const groups = [['resort', 'Resort'], ['pass', 'Backcountry']];
  $('list').innerHTML = groups.map(([kind, title]) => {
    const rs = order().filter(r => (r.kind || 'resort') === kind);
    return rs.length ? `<h2 class="rgroup">${title}</h2>${rs.map(card).join('')}` : '';
  }).join('');
  $('list').querySelectorAll('.st-scroll.has-past').forEach(s => { const v = at[s.closest('.rcard').dataset.id]; if (v != null) s.dataset.at = v; });
  fitStrips();
}

async function load(force) {
  $('status').textContent = 'Loading…';
  $('refresh').classList.add('spin');
  try { resorts = await loadResorts(); } catch (e) { $('status').textContent = `Couldn't load the forecast points: ${e.message}`; $('refresh').classList.remove('spin'); return; }
  if (force) resorts.forEach(r => delete got[r.id]);
  render();
  // A saved forecast too old to reuse is drawn at once and replaced when the fresh one arrives; if
  // that fails, the saved one stays
  await Promise.all(resorts.map(r => fetchAll(force, r.id, s => { got[r.id] = { raw: s, b: build(s) }; render(); $('status').textContent = 'Saved forecasts · updating…'; })
    .then(raw => { got[r.id] = { raw, b: build(raw) }; })
    .catch(e => { if (!got[r.id]?.raw) got[r.id] = { error: e.message }; })
    .finally(render)));
  const ok = resorts.filter(r => got[r.id]?.raw);
  const at = Math.min(...ok.map(r => got[r.id].raw.at));
  const saved = ok.some(r => got[r.id].raw.saved);
  $('refresh').classList.remove('spin');
  $('status').innerHTML = ok.length ? `${saved ? 'Saved' : 'Updated'} ${new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}${saved ? ", couldn't update" : ''}` : 'Forecasts unavailable';
}

$('list').addEventListener('click', ev => {
  // The strip sits above the card's link so it can be swiped; a tap on it opens the forecast too
  const strip = ev.target.closest('.st-scroll');
  if (strip) { location.href = `forecast?r=${strip.closest('.rcard').dataset.id}`; return; }
  const btn = ev.target.closest('[data-star]');
  if (!btn) return;
  const id = btn.dataset.star, f = favs();
  setFavs(f.includes(id) ? f.filter(x => x !== id) : [...f, id]);
  render();
});
$('refresh').onclick = () => load(true);
$('legend').innerHTML = snowLegend();
load(false);
