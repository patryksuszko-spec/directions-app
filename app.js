(() => {
  const $ = id => document.getElementById(id), PREVIEW = document.documentElement.hasAttribute('data-preview');
  const store = {
    get(k, d) { try { return JSON.parse(localStorage.getItem('directions.' + k)) ?? d; } catch { return d; } },
    set(k, v) { try { localStorage.setItem('directions.' + k, JSON.stringify(v)); } catch { toast('This phone wouldn’t save that'); } }
  };
  const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
  // Saved settings are checked on the way in, so a damaged or planted value can't reach the rules
  const LIMITS = { slowMin: [3, 30], minSave: [1, 15], sideExtra: [0, 10], busySec: [15, 180], pins: [1, 9] };
  const coord = p => p && Number.isFinite(p.lat) && Number.isFinite(p.lon) && Math.abs(p.lat) <= 85 && Math.abs(p.lon) <= 180;
  function clean(v) {
    const d = { ...Engine.DEFAULTS, homeText: '', workText: '', night: false, speak: false }, o = { ...d }; if (!v || typeof v !== 'object') return o;
    for (const [k, [lo, hi]] of Object.entries(LIMITS)) if (Number.isFinite(v[k])) o[k] = Math.min(hi, Math.max(lo, Math.round(v[k])));
    for (const k of ['side', 'tolls', 'night', 'speak']) if (typeof v[k] === 'boolean') o[k] = v[k];
    for (const k of ['homeText', 'workText']) if (typeof v[k] === 'string') o[k] = v[k].slice(0, 200);
    if (v.normal === 'usual') o.normal = 'usual';
    if (Array.isArray(v.spots)) o.spots = v.spots.filter(coord).slice(0, 4).map(p => ({ lat: p.lat, lon: p.lon }));
    return o;
  }
  const goodKey = k => typeof k === 'string' && /^[\w-]{16,128}$/.test(k);
  let S = clean(store.get('settings', null));
  let key = PREVIEW ? '' : [store.get('key', '')].filter(goodKey)[0] || '', me = null, plan = null, shown = null, run = 0, askFor = null;
  const live = () => !!key;
  const saveS = () => store.set('settings', S);
  let tt; function toast(t, ms = 4200) { $('toast').textContent = t; $('toast').hidden = false; clearTimeout(tt); tt = setTimeout(() => $('toast').hidden = true, ms); }
  const say = t => { try { speechSynthesis.cancel(); const u = new SpeechSynthesisUtterance(t); u.lang = 'en-CA'; speechSynthesis.speak(u); } catch { } };

  // ---------- TomTom ----------
  const fail = (code, msg, fatal) => Object.assign(new Error(msg), { code, fatal });
  function count(kind) { const m = new Date().toLocaleDateString('en-CA').slice(0, 7), u = store.get('used', {}); const n = u.m === m ? u : { m, route: 0, search: 0 }; n[kind]++; store.set('used', n); }
  // A brake, so a fault or a stuck button can't burn through the free plan
  const recentCalls = [];
  function brake(kind) {
    const u = store.get('used', {}), m = new Date().toLocaleDateString('en-CA').slice(0, 7), now = Date.now();
    while (recentCalls.length && now - recentCalls[0] > 60000) recentCalls.shift();
    if (recentCalls.length >= 40) throw fail('LIMIT', 'That’s a lot of checks at once. Wait a minute and try again.', true);
    if (u.m === m && u[kind] >= { route: 19500, search: 2450 }[kind]) throw fail('LIMIT', 'You’re at this month’s free TomTom limit, so the app stopped itself.', true);
    recentCalls.push(now);
  }
  async function tomtom(path, params, body, kind) {
    const u = new URL('https://api.tomtom.com/' + path); for (const [k, v] of params) u.searchParams.append(k, v); u.searchParams.set('key', key);
    const stop = new AbortController(), timer = setTimeout(() => stop.abort(), 20000); let r;
    if (kind) { brake(kind); count(kind); }
    try { r = await fetch(u, { signal: stop.signal, referrerPolicy: 'strict-origin', credentials: 'omit', redirect: 'error', cache: 'no-store', ...(body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) }); }
    catch { throw fail('NET', 'Can’t reach TomTom. Check your signal and try again.', true); } finally { clearTimeout(timer); }
    if (r.status === 401 || r.status === 403) throw fail('KEY', 'TomTom didn’t accept the key. Check it in Settings.', true);
    if (r.status === 429) throw fail('LIMIT', 'TomTom’s request limit is reached. Try again in a bit.', true);
    if (!r.ok) throw fail('NO_ROUTE', 'TomTom couldn’t find a route there.');
    return r.json();
  }
  const api = { route: async ({ from, to, traffic, avoid, alts, body }) => {
    if (!live()) { await new Promise(r => setTimeout(r, 130)); return Sample.route({ traffic, avoid, alts, body }); }
    const p = [['traffic', traffic], ['travelMode', 'car'], ['routeType', 'fastest'], ['computeTravelTimeFor', 'all'], ['sectionType', 'motorway'], ['sectionType', 'traffic'], ['instructionsType', 'text'], ['language', 'en-US'], ...avoid.map(a => ['avoid', a])];
    if (alts) p.push(['maxAlternatives', alts]);
    const routes = (await tomtom(`routing/1/calculateRoute/${from.join(',')}:${to.join(',')}/json`, p, body, 'route')).routes;
    const num = n => Number.isFinite(n) && n >= 0 && n < 1e7;   // drop anything that isn't a sane route
    return (Array.isArray(routes) ? routes : []).slice(0, 6).filter(r => num(r?.summary?.travelTimeInSeconds) && Array.isArray(r.legs) && r.legs.every(l => Array.isArray(l.points) && l.points.every(q => coord({ lat: q.latitude, lon: q.longitude }))) && r.legs.reduce((t, l) => t + l.points.length, 0) > 1)
      .map(r => { const n = r.legs.reduce((t, l) => t + l.points.length, 0); return { ...r, sections: (Array.isArray(r.sections) ? r.sections : []).filter(x => Number.isInteger(x.startPointIndex) && Number.isInteger(x.endPointIndex) && x.startPointIndex >= 0 && x.endPointIndex < n && x.startPointIndex <= x.endPointIndex) }; });
  } };
  async function find(q) {
    const p = [['limit', 8], ['countrySet', 'CA,US'], ['language', 'en-US']]; if (me) p.push(['lat', me[0]], ['lon', me[1]]);
    const j = await tomtom(`search/2/search/${encodeURIComponent(q)}.json`, p, null, 'search');
    return (Array.isArray(j.results) ? j.results : []).slice(0, 8).filter(r => coord(r.position) && (r.entryPoints || []).every(e => coord(e.position))).map(r => ({ name: String(r.poi?.name || r.address?.freeformAddress || q).slice(0, 120), sub: r.poi ? r.address?.freeformAddress || '' : '', to: [(r.entryPoints?.find(e => e.type === 'main') || r).position.lat, (r.entryPoints?.find(e => e.type === 'main') || r).position.lon] }));
  }

  // ---------- Map ----------
  const map = L.map('map', { zoomControl: false, attributionControl: false }).setView([43.70, -79.45], 12);
  let base = L.layerGroup().addTo(map), over = L.layerGroup().addTo(map), marks = L.layerGroup().addTo(map), meMark;
  const css = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
  const setCredit = t => $('credit').replaceChildren(el('a', { href: 'https://leafletjs.com', target: '_blank', rel: 'noopener', textContent: 'Leaflet' }), ' | ' + t);
  function drawBase() {
    base.clearLayers(); document.documentElement.toggleAttribute('data-night', S.night);
    $('badge').hidden = live();
    if (live()) {
      const o = { tileSize: 512, zoomOffset: -1, maxZoom: 20, minZoom: 3 }, k = encodeURIComponent(key);
      L.tileLayer(`https://api.tomtom.com/map/1/tile/basic/${S.night ? 'night' : 'main'}/{z}/{x}/{y}.png?tileSize=512&key=${k}`, o).addTo(base);
      L.tileLayer(`https://api.tomtom.com/traffic/map/4/tile/flow/${S.night ? 'relative0-dark' : 'relative0'}/{z}/{x}/{y}.png?tileSize=512&key=${k}`, { ...o, opacity: .75 }).addTo(base);
      setCredit('© TomTom');
      tomtom('map/2/copyrights/caption.json', []).then(j => setCredit(String(j.copyrightsCaption || '© TomTom').slice(0, 200))).catch(() => { });
      return;
    }
    setCredit('Invented sample map');
    const order = ['side', 'ramp', 'main', 'hwy'], w = { side: 4, ramp: 5, main: 8, hwy: 13 }, ll = e => [Sample.node[e.a], Sample.node[e.b]], o = { interactive: false, lineCap: 'round' };
    const n = Sample.node, park = [n['5,1'], n['6,1'], n['6,3'], n['5,3']], lake = [n['0,13'], n['9,13']].map(p => [p[0] - .004, p[1]]);
    L.polygon(park, { ...o, stroke: false, fillColor: S.night ? '#26402e' : '#c5dfb4', fillOpacity: 1 }).addTo(base);
    L.polygon([[lake[0][0] - .002, lake[0][1] - .3], lake[0], lake[1], [lake[1][0], lake[1][1] + .3], [43.5, -79.1], [43.5, -79.9]], { ...o, stroke: false, fillColor: S.night ? '#1d3a4a' : '#b5d9e6', fillOpacity: 1 }).addTo(base);
    for (const c of order) for (const e of Sample.edges) if (e.cls === c) L.polyline(ll(e), { ...o, weight: w[c] + 3, color: css('--casing') }).addTo(base);
    for (const c of order) for (const e of Sample.edges) if (e.cls === c) L.polyline(ll(e), { ...o, weight: w[c], color: css('--road') }).addTo(base);
    for (const e of Sample.edges) if (e.cls === 'hwy' || e.cls === 'main') { const q = Sample.live(e) / e.kmh; L.polyline(ll(e), { ...o, weight: e.cls === 'hwy' ? 6 : 4, color: q < .35 ? '#d63a2a' : q < .75 ? '#f0961e' : '#4fa564' }).addTo(base); }
  }
  const pin = (p, c, s) => L.marker(p, { interactive: false, icon: L.divIcon({ className: '', html: el('div', { className: c + ' mk' }), iconSize: [s, s], iconAnchor: [s / 2, s / 2] }) });
  function drawSpots() { marks.clearLayers(); S.spots.forEach(p => pin([p.lat, p.lon], 'spot', 30).addTo(marks)); }
  function drawMe(p) { me = p; if (meMark) meMark.setLatLng(p); else meMark = pin(p, 'me', 24).addTo(map); }
  function fit(pts) {
    const wide = innerWidth >= 760 || (innerHeight <= 480 && innerWidth >= 600), b = $('plan').offsetHeight;
    map.fitBounds(L.latLngBounds(pts), { paddingTopLeft: wide ? [$('plan').offsetWidth + 50, 40] : [34, live() ? 40 : 122], paddingBottomRight: [wide ? 90 : 72, wide ? 40 : b + 34], animate: false });
  }
  // Our route looks like a road: dark lane with a yellow centre line
  function drawRoutes() {
    over.clearLayers();
    for (const c of plan.considered) if (c.r !== shown) L.polyline(c.r.pts, { color: '#6b7280', weight: 7, opacity: .75, interactive: false }).addTo(over);
    const o = { interactive: false, lineJoin: 'round', lineCap: 'round' };
    L.polyline(shown.pts, { ...o, color: '#fff', weight: 17 }).addTo(over); L.polyline(shown.pts, { ...o, color: '#16181a', weight: 13 }).addTo(over);
    L.polyline(shown.pts, { ...o, color: '#ffc91f', weight: 3.5, dashArray: '9 11', lineCap: 'butt' }).addTo(over);
    pin(plan.to, 'end', 30).addTo(over);
  }

  // ---------- Screens ----------
  function view(id) {
    for (const x of ['home', 'wait', 'plan', 'search', 'settings', 'drive']) $(x).hidden = x !== id;
    const b = $(id); if (b.classList.contains('sheet')) document.documentElement.style.setProperty('--sheet', b.offsetHeight + 'px');
    $('scene').hidden = id !== 'plan' && id !== 'home';
  }
  const goHome = () => { run++; askFor = null; if (plan) { view('plan'); return; } view('home'); };
  document.querySelectorAll('[data-home]').forEach(b => b.onclick = goHome);
  function locate() {
    if (!live()) { drawMe(Sample.from); return Promise.resolve(Sample.from); }
    return new Promise((ok, no) => {
      if (!navigator.geolocation) return no(fail('GPS', 'This browser has no location.'));
      navigator.geolocation.getCurrentPosition(p => { drawMe([p.coords.latitude, p.coords.longitude]); ok(me); },
        e => no(fail('GPS', e.code === 1 ? 'Location is off for this app. Turn it on in iPhone Settings, under Privacy, Location Services.' : 'Can’t get your location yet. Try again outside.')), { enableHighAccuracy: true, timeout: 12000, maximumAge: 15000 });
    });
  }
  async function start(dest) {
    const mine = ++run; view('wait');
    try {
      const from = await locate(), p = await Engine.plan(from, dest.to, S, api);
      if (mine !== run) return;
      plan = p; plan.dest = dest; shown = p.pick; showPlan(); if (S.speak) say(spoken());
    } catch (e) { if (mine === run) { plan = null; over.clearLayers(); view('home'); toast(e.code ? (e.code === 'NO_ROUTE' ? 'No route found to that spot.' : e.message) : 'Something went wrong planning that. Try again.', 7000); } }
  }
  const clock = d => new Date(d).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  function spoken() { const x = Engine.explain(plan); return `${x.head}. ${x.line} ${x.side} ${Engine.mins(plan.pick.live)} minutes. You’ll get there at ${clock(plan.at + plan.pick.live * 1000)}.`; }
  function showPlan() {
    const x = Engine.explain(plan), m = Engine.mins, mine = shown === plan.pick;
    $('mins').textContent = m(shown.live); $('arr').textContent = `${clock(plan.at + shown.live * 1000)} arrival, ${(shown.len / 1000).toFixed(1)} km`;
    $('head').textContent = mine ? x.head : 'You picked this one'; $('line').textContent = mine ? x.line : `Your rules chose the other way, ${m(plan.pick.live)} min.`; $('sideLine').textContent = mine ? x.side : ''; $('sideLine').hidden = !mine || !x.side;
    const max = Math.max(...plan.considered.map(c => c.r.live));
    $('bars').replaceChildren(...(plan.considered.length > 1 ? plan.considered.map(c => {
      const base = Math.min(c.r.normal, c.r.live), i = el('i'), j = el('i'); i.style.width = base / max * 100 + '%'; j.style.width = (c.r.live - base) / max * 100 + '%';
      const b = el('button', { className: 'cmp' }, el('span', { textContent: c.name }), el('span', { className: 't' }, i, j), el('b', { textContent: m(c.r.live) + ' min' }));
      b.setAttribute('aria-pressed', c.r === shown); b.onclick = () => { shown = c.r; showPlan(); }; return b;
    }).concat(el('div', { className: 'sub' }, el('i', { className: 'key' }), 'Time lost to traffic. Tap a route to use it.')) : []));
    const q = { ...plan, pick: shown }; $('go').href = Engine.googleUrl(q);
    const n = Engine.pins(q).length; $('note').textContent = `Go opens Google Maps${n ? ` with ${n} stop${n > 1 ? 's' : ''} to hold it to this route` : ''}. Traffic checked at ${clock(plan.at)}.`;
    $('turns').replaceChildren(el('ol', {}, ...shown.steps.map((s, i) => el('li', {}, el('b', { textContent: i ? (s.d / 1000).toFixed(1) + ' km' : 'Start' }), el('span', { textContent: s.text })))));
    $('turns').hidden = true; $('bTurns').setAttribute('aria-expanded', false); view('plan'); $('plan').scrollTop = 0; drawRoutes(); fit(shown.pts);
  }
  $('go').onclick = e => { if (!live()) { e.preventDefault(); toast('This is the sample city. With your TomTom key in, Go opens the real route in Google Maps.', 6000); } };
  $('bRead').onclick = () => say(spoken() + ' ' + (shown.steps.length ? 'Turns: ' + shown.steps.map(s => s.text).join('. ') : ''));
  $('bTurns').onclick = () => { const h = $('turns').hidden = !$('turns').hidden; $('bTurns').setAttribute('aria-expanded', !h); if (!h) $('turns').scrollIntoView({ block: 'nearest' }); };
  $('bAgain').onclick = () => start(plan.dest);
  $('bClose').onclick = () => { plan = null; over.clearLayers(); try { speechSynthesis.cancel(); } catch { } view('home'); };
  document.addEventListener('visibilitychange', () => { if (!document.hidden && plan && live() && !$('plan').hidden && Date.now() - plan.at > 180000) start(plan.dest); });

  // ---------- Search. Only what you typed is remembered, and it's looked up fresh each time ----------
  function remember(q) { store.set('recent', [q, ...store.get('recent', []).filter(x => x !== q)].slice(0, 4)); drawRecent(); }
  function drawRecent() {
    $('recent').replaceChildren(...(live() ? store.get('recent', []).slice(0, 3) : []).map(q => { const b = el('button', { textContent: q }); b.onclick = () => openSearch(q); return b; }));
  }
  function openSearch(q = '') { view('search'); $('q').value = q; $('hits').replaceChildren(); if (q) lookup(q); else $('q').focus(); }
  const hit = (h, q) => { const b = el('button', { className: 'hit' }, el('div', {}, h.name, el('small', { textContent: h.sub }))); b.onclick = () => { if (q) remember(q); start(h); }; return b; };
  async function lookup(q) {
    $('hits').replaceChildren(el('p', { className: 'sub', textContent: 'Looking' }));
    if (!live()) return $('hits').replaceChildren(el('p', { className: 'sub', textContent: 'The sample city has one place to go.' }), hit({ name: Sample.toName, sub: 'Dock St', to: Sample.to }));
    const mine = ++run; try { if (!me) await locate().catch(() => { }); const r = await find(q); if (mine === run) $('hits').replaceChildren(...(r.length ? r.map(h => hit(h, q)) : [el('p', { textContent: 'Nothing found. Try the street and city.' })])); }
    catch (e) { if (mine === run) $('hits').replaceChildren(el('p', { textContent: e.message })); }
  }
  $('where').onclick = () => openSearch(); $('fFind').onsubmit = e => { e.preventDefault(); const q = $('q').value.trim(); $('q').blur(); if (q) lookup(q); };
  const saved = (k, id) => () => { if (!live()) return start({ name: Sample.toName, to: Sample.to }); if (S[k]) openSearch(S[k]); else { openSettings(); $(k).scrollIntoView({ block: 'center' }); toast('Type the address here first'); } };
  $('bHome').onclick = saved('homeText'); $('bWork').onclick = saved('workText');

  // ---------- Settings ----------
  const unit = { slowMin: v => v + ' min', minSave: v => v + ' min', sideExtra: v => v + ' min', busySec: v => v < 60 ? v + ' sec' : v / 60 + ' min', pins: v => v };
  let rulesWere = '';
  const rules = () => JSON.stringify(Object.keys(Engine.DEFAULTS).map(k => S[k]));
  function openSettings() {
    rulesWere = rules(); view('settings');
    for (const k of Object.keys(unit)) { const i = $(k); i.value = S[k]; const out = i.parentElement.querySelector('output'), f = () => out.textContent = unit[k](+i.value); f(); i.oninput = () => { S[k] = +i.value; f(); saveS(); }; }
    for (const k of ['side', 'tolls', 'night', 'speak']) { $(k).checked = S[k]; $(k).onchange = () => { S[k] = $(k).checked; saveS(); if (k === 'night') { drawBase(); if (plan) drawRoutes(); } }; }
    $('normal').value = S.normal; $('normal').onchange = () => { S.normal = $('normal').value; saveS(); };
    for (const k of ['homeText', 'workText']) { $(k).value = S[k]; $(k).oninput = () => { S[k] = $(k).value.trim(); saveS(); }; }
    $('liveKey').hidden = PREVIEW; const u = store.get('used', { route: 0, search: 0 }); $('used').textContent = key ? `Key saved on this phone. This month from here: ${u.route} of 20,000 free route checks, ${u.search} of 2,500 free searches.` : 'The key is kept on this phone and only sent to TomTom.';
    listSpots(); stats();
  }
  $('bSettings').onclick = openSettings;
  document.querySelector('#settings [data-home]').onclick = () => { if (plan && rules() !== rulesWere) start(plan.dest); else goHome(); };
  function listSpots() { $('spots').replaceChildren(...S.spots.map((p, i) => { const b = el('button', { className: 'soft', textContent: 'Remove' }); b.onclick = () => { S.spots = S.spots.filter((_, j) => j !== i); saveS(); drawSpots(); listSpots(); }; return el('div', { className: 'row' }, el('div', {}, `Spot ${i + 1}`, el('small', { textContent: p.lat.toFixed(4) + ', ' + p.lon.toFixed(4) })), b); })); }
  map.on('contextmenu', e => {
    if (S.spots.length >= 4) return toast('You have 4 spots. Remove one in Settings first.');
    S.spots = [...S.spots, { lat: e.latlng.lat, lon: e.latlng.lng }]; saveS(); drawSpots(); toast('Marked. Routes will stay away from here.'); if (plan) start(plan.dest);
  });
  $('fKey').onsubmit = async e => {
    e.preventDefault(); const was = key, k = $('apikey').value.trim(); if (!k) return; if (!goodKey(k)) return toast('That doesn’t look like a TomTom key. Copy it again.'); key = k; toast('Testing the key', 20000);
    try { await tomtom('routing/1/calculateRoute/43.7,-79.45:43.65,-79.38/json', [['traffic', true]], null, 'route'); store.set('key', k); $('apikey').value = ''; plan = null; over.clearLayers(); drawBase(); drawRecent(); toast('Key works. You’re on live traffic.'); view('home'); locate().then(p => map.setView(p, 14)).catch(x => toast(x.message, 7000)); }
    catch (x) { key = was; toast(x.message, 7000); }
  };
  let sure = {}; const twice = (b, f) => { const label = b.textContent; b.onclick = () => { if (sure[b.id]) { clearTimeout(sure[b.id]); sure[b.id] = 0; b.textContent = label; f(); } else { b.textContent = 'Tap again to confirm'; sure[b.id] = setTimeout(() => { sure[b.id] = 0; b.textContent = label; }, 4000); } }; };
  twice($('bForget'), () => { try { localStorage.removeItem('directions.key'); } catch { } key = ''; plan = null; over.clearLayers(); drawBase(); drawRecent(); openSettings(); });

  // ---------- My road data: kept in this phone's own database ----------
  const db = new Promise((ok, no) => { try { const r = indexedDB.open('directions', 1); r.onupgradeneeded = () => r.result.createObjectStore('points', { autoIncrement: true }); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); } catch (e) { no(e); } }); db.catch(() => { });
  const tx = async (mode, f) => { const d = await db; return new Promise((ok, no) => { const t = d.transaction('points', mode), r = f(t.objectStore('points')); t.oncomplete = () => ok(r?.result); t.onerror = t.onabort = () => no(t.error); }); };
  const allPoints = () => tx('readonly', s => s.getAll()).catch(() => []);
  async function stats() { const s = Engine.summarize(await allPoints()); $('stats').replaceChildren(...[[s.drives, 'drives'], [s.km.toFixed(1), 'km logged'], [Math.round(s.kmh), 'km/h average']].map(([a, b]) => el('div', {}, el('b', { textContent: a }), b))); }
  twice($('bWipe'), () => tx('readwrite', s => s.clear()).then(() => { stats(); toast('Deleted'); }).catch(() => toast('Couldn’t delete it')));
  $('bExport').onclick = async () => {
    const p = await allPoints(); if (!p.length) return toast('No drives logged yet');
    const csv = 'drive,time,latitude,longitude,speed_kmh,heading,accuracy_m\n' + p.map(x => [x.d, new Date(x.t).toISOString(), x.la, x.lo, x.s, x.h ?? '', x.a].join(',')).join('\n');
    const f = new File([csv], 'my-road-data.csv', { type: 'text/csv' });
    try { if (navigator.canShare?.({ files: [f] })) return await navigator.share({ files: [f] }); } catch (e) { if (e.name === 'AbortError') return; }
    const a = el('a', { href: URL.createObjectURL(f), download: f.name }); document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 20000);
  };
  let log = null;
  async function awake() { try { log.lock = await navigator.wakeLock.request('screen'); } catch { } }
  async function flush() { if (!log?.buf.length) return; const b = log.buf; log.buf = []; try { await tx('readwrite', s => { b.forEach(p => s.add(p)); }); } catch { if (log) log.buf = [...b, ...log.buf]; $('dmsg').textContent = 'This phone isn’t letting the app save. Speeds are not being kept.'; } }
  $('bLog').onclick = () => {
    if (PREVIEW) return toast('Speed logging needs the live version. This preview can’t use GPS.');
    if (!navigator.geolocation) return toast('This browser has no location.');
    view('drive'); log = { d: Date.now(), t0: Date.now(), n: 0, km: 0, buf: [], last: null }; awake();
    for (const [i, v] of [['speed', '0'], ['dkm', '0.0'], ['dmin', '0'], ['dn', '0'], ['dmsg', 'Waiting for GPS']]) $(i).textContent = v;
    log.watch = navigator.geolocation.watchPosition(p => {
      const c = p.coords, q = { d: log.d, t: p.timestamp, la: +c.latitude.toFixed(6), lo: +c.longitude.toFixed(6), h: c.heading == null || isNaN(c.heading) ? null : Math.round(c.heading), a: Math.round(c.accuracy) }, l = log.last;
      const gap = l ? (q.t - l.t) / 1000 : 0; if (l && gap < 1) return;
      const step = l ? Engine.dist([l.la, l.lo], [q.la, q.lo]) : 0, kmh = c.speed != null && c.speed >= 0 ? c.speed * 3.6 : gap ? step / gap * 3.6 : 0;
      if (q.a > 60) { $('dmsg').textContent = 'GPS is weak right now'; return; }
      q.s = +kmh.toFixed(1); log.last = q; log.buf.push(q); log.n++; if (l && gap < 30) log.km += step / 1000; drawMe([q.la, q.lo]);
      $('dmsg').textContent = 'Keep this screen open while you drive'; $('speed').textContent = Math.round(kmh); $('dkm').textContent = log.km.toFixed(1); $('dmin').textContent = Math.floor((Date.now() - log.t0) / 60000); $('dn').textContent = log.n;
      if (log.buf.length >= 10) flush();
    }, e => $('dmsg').textContent = e.code === 1 ? 'Location is off for this app. Turn it on in iPhone Settings.' : 'Lost GPS, waiting for it', { enableHighAccuracy: true, maximumAge: 0 });
  };
  document.addEventListener('visibilitychange', () => { if (!log) return; if (document.hidden) flush(); else awake(); });
  $('stop').onclick = async () => { navigator.geolocation.clearWatch(log.watch); await flush(); log.lock?.release?.(); const km = log.km; log = null; goHome(); toast(`Saved ${km.toFixed(1)} km to your road data`); };
  $('bMe').onclick = () => locate().then(p => map.setView(p, live() ? 15 : 13)).catch(e => toast(e.message, 7000));

  // ---------- Start ----------
  const scenes = { jam: 'Highway jammed', mains: 'Main roads busy', clear: 'All clear', all: 'All jammed' };
  function drawScenes() { $('scene').replaceChildren(...Object.entries(scenes).map(([k, t]) => { const b = el('button', { textContent: t }); b.setAttribute('aria-pressed', Sample.getScene() === k); b.onclick = () => { Sample.setScene(k); drawBase(); drawScenes(); start({ name: Sample.toName, to: Sample.to }); }; return b; })); }
  if (!PREVIEW) $('badgeText').textContent = 'Sample city. Add your TomTom key in Settings to go live.';
  drawBase(); drawSpots(); drawScenes(); drawRecent(); view('home');
  if (live()) locate().then(p => map.setView(p, 14)).catch(e => toast(e.message, 7000));
  else { drawMe(Sample.from); map.setView([43.704, -79.462], 12.0); }
  navigator.storage?.persist?.().catch?.(() => { });
})();
