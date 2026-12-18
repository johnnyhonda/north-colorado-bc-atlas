// Forecast Accuracy (the primary resort's scorecard, Steamboat): renders /api/scorecard, which the nightly worker
// (worker/index.js) builds. How each column is scored is in the worker and the README; the page
// shows the numbers only. ↺ marks a forecast rebuilt afterwards from archived model runs rather
// than saved live that morning.

const $ = id => document.getElementById(id);
const f2 = v => v == null ? '<span class="muted">–</span>' : v.toFixed(2);
const f1 = v => v == null ? '<span class="muted">–</span>' : v.toFixed(1);
const r0 = v => v == null ? '<span class="muted">–</span>' : Math.round(v).toString();
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const day = d => `${DOW[new Date(d + 'T12:00:00Z').getUTCDay()]} ${+d.slice(5, 7)}/${+d.slice(8, 10)}`;
const leadName = n => n === 1 ? '1 day out' : `${n} days out`;

function renderWater(s) {
  const rows = s.leads.filter(l => l.days).map(l => {
    const cells = [['blend', l.water.blend], ...s.models.map(m => [m.id, l.water.raw[m.id]])];
    const best = Math.min(...cells.map(c => c[1]).filter(v => v != null));
    return `<tr><th>${leadName(l.lead)}<small>${l.days} days · ${l.wetDays} wet${l.reconstructedDays ? ` · ${l.reconstructedDays} ↺` : ''}</small></th>
      ${cells.map(([id, v]) => `<td class="${v === best ? 'best' : ''} ${id === 'blend' ? 'blendcol' : ''}">${f2(v)}"</td>`).join('')}
      <td class="muted">${l.water.bias == null ? '–' : (l.water.bias > 0 ? '+' : '') + l.water.bias.toFixed(2) + '"'}</td></tr>`;
  });
  $('water').innerHTML = rows.length ? `<table class="mtable score">
    <thead><tr><th></th><th>Blend</th>${s.models.map(m => `<th>${m.name} <small>raw</small></th>`).join('')}<th>Blend bias</th></tr></thead>
    <tbody>${rows.join('')}</tbody></table>` : `<p class="muted">No scored days yet.</p>`;
}

function renderTemp(s) {
  const rows = s.leads.filter(l => l.days && (l.temp.hi != null || l.temp.lo != null)).map(l => `<tr><th>${leadName(l.lead)}</th>
    <td class="blendcol ${l.temp.hi <= l.temp.hiRaw ? 'best' : ''}">${f1(l.temp.hi)}°</td><td>${f1(l.temp.hiRaw)}°</td>
    <td class="blendcol ${l.temp.lo <= l.temp.loRaw ? 'best' : ''}">${f1(l.temp.lo)}°</td><td>${f1(l.temp.loRaw)}°</td></tr>`);
  $('temp').innerHTML = rows.length ? `<table class="mtable score">
    <thead><tr><th></th><th>High</th><th>High <small>raw</small></th><th>Low</th><th>Low <small>raw</small></th></tr></thead>
    <tbody>${rows.join('')}</tbody></table>` : '<p class="muted">No scored days yet.</p>';
}

// The way OpenSnow scored PEAKS 2.0: significant-error rate and how often each forecast was best
function renderPeaks(s) {
  const ls = s.leads.filter(l => l.days && l.water.sig);
  if (!ls.length) { $('peaks').innerHTML = '<p class="muted">No scored days yet.</p>'; return; }
  const pct = v => v == null ? '<span class="muted">–</span>' : `${v}%`;
  const ids = ['blend', ...s.models.map(m => m.id)];
  const head = `<th>Blend</th>${s.models.map(m => `<th>${m.name} <small>raw</small></th>`).join('')}`;
  const sigRows = ls.map(l => {
    const v = ids.map(id => id === 'blend' ? l.water.sig.blend : l.water.sig.raw[id]);
    const lo = Math.min(...v.filter(x => x != null));
    return `<tr><th>${leadName(l.lead)}</th>${v.map((x, i) => `<td class="${x === lo ? 'best' : ''} ${i === 0 ? 'blendcol' : ''}">${pct(x)}</td>`).join('')}</tr>`;
  });
  const bestRows = ls.filter(l => l.water.best?.days).map(l => {
    const v = ids.map(id => l.water.best.share[id]);
    const hi = Math.max(...v.filter(x => x != null));
    return `<tr><th>${leadName(l.lead)}<small>${l.water.best.days} days</small></th>${v.map((x, i) => `<td class="${x === hi ? 'best' : ''} ${i === 0 ? 'blendcol' : ''}">${pct(x)}</td>`).join('')}</tr>`;
  });
  const tRows = ls.filter(l => l.temp.sig != null).map(l => `<tr><th>${leadName(l.lead)}</th><td class="blendcol ${l.temp.sig <= l.temp.sigRaw ? 'best' : ''}">${pct(l.temp.sig)}</td><td>${pct(l.temp.sigRaw)}</td></tr>`);
  $('peaks').innerHTML = `
    <h3 class="sub-h">Water: days 0.5"+ off</h3>
    <table class="mtable score"><thead><tr><th></th>${head}</tr></thead><tbody>${sigRows.join('')}</tbody></table>
    <h3 class="sub-h">Water: days closest</h3>
    ${bestRows.length ? `<table class="mtable score"><thead><tr><th></th>${head}</tr></thead><tbody>${bestRows.join('')}</tbody></table>` : '<p class="muted">No wet days scored yet.</p>'}
    <h3 class="sub-h">Temperature: days 3°F+ off</h3>
    <table class="mtable score"><thead><tr><th></th><th>Blend</th><th>Raw</th></tr></thead><tbody>${tRows.join('')}</tbody></table>`;
}

function renderRecent(s) {
  const fc = f => f ? `${f.reconstructed ? '<span class="recon" title="Rebuilt">↺</span>' : ''}${f2(f.water)}" <small>${f1(f.snow)}" snow · ${r0(f.hi)}°/${r0(f.lo)}°</small>` : '<span class="muted">–</span>';
  $('recent').innerHTML = s.recent.length ? `<table class="mtable score recent">
    <thead><tr><th></th><th>Measured</th><th>1 day out</th><th>3 days out</th><th>5 days out</th></tr></thead>
    <tbody>${s.recent.map(o => `<tr><th>${day(o.date)}</th>
      <td class="blendcol">${f2(o.water)}" <small>+${o.depthGain ?? '–'}" depth · ${r0(o.hi)}°/${r0(o.lo)}°</small></td>
      <td>${fc(o.f1)}</td><td>${fc(o.f3)}</td><td>${fc(o.f5)}</td></tr>`).join('')}</tbody></table>`
    : '<p class="muted">No measured days saved yet.</p>';
}

function renderWind(s) {
  const w = s.wind;
  if (!w) { $('wind').innerHTML = '<p class="muted">Not started</p>'; return; }
  const tile = (v, l) => `<div class="tile"><b>${v}</b><span>${l}</span></div>`;
  const st = w.station.split(' (')[0];   // "Storm Peak Laboratory (STORM), 10,531 ft" -> "Storm Peak Laboratory"
  $('wind').innerHTML = `<div class="obs-tiles">${w.active
    ? tile('On', st) + tile(`×${w.speed.toFixed(2)}`, 'wind') + tile(`×${w.gust.toFixed(2)}`, 'gusts') + tile(w.days, 'days')
    : tile('Learning', st) + tile(`${w.days}/${w.needDays}`, 'days') + (w.speed ? tile(`×${w.speed.toFixed(2)}`, 'wind so far') : '')}</div>`;
}

(async () => {
  try {
    const r = await fetch('api/scorecard');
    if (!r.ok) throw new Error(`${r.status}: only on the live site`);
    const s = await r.json();
    $('status').innerHTML = s.since
      ? `<span class="part">${s.point?.name || 'Steamboat'} · ${s.snapshots} forecasts since ${day(s.since)}</span>${s.reconstructed ? `<span class="part">${s.reconstructed} rebuilt ↺</span>` : ''}`
      : 'No forecasts saved yet';
    renderWater(s); renderTemp(s); renderPeaks(s); renderRecent(s); renderWind(s);
  } catch (e) {
    $('status').innerHTML = `<span class="warn">Couldn't load (${e.message})</span>`;
  }
})();
