// The routing rules. No screen code in here, so it can be tested on its own.
const Engine = (() => {
  const R = 6371000, rad = Math.PI / 180;
  const DEFAULTS = {
    slowMin: 10,      // highway must be this many minutes slower than normal before leaving it
    minSave: 1,       // back roads must get there at least this many minutes sooner
    side: true,       // off the highway, go around busy main roads
    sideExtra: 3,     // minutes allowed for staying off busy roads
    busySec: 30,      // a stretch counts as busy from this many seconds of delay
    tolls: true,      // avoid tolls
    normal: 'empty',  // 'empty' = no traffic at all, 'usual' = usual for this time of day
    pins: 9,          // most pins sent to Google Maps
    spots: []         // places the driver marked to stay away from: {lat, lon}
  };
  const dist = (a, b) => {
    const x = (b[1] - a[1]) * rad * Math.cos((a[0] + b[0]) / 2 * rad), y = (b[0] - a[0]) * rad;
    return Math.hypot(x, y) * R;
  };
  const cumulative = p => { const c = [0]; for (let i = 1; i < p.length; i++) c.push(c[i - 1] + dist(p[i - 1], p[i])); return c; };
  function toSegment(p, a, b) {
    const k = Math.cos(p[0] * rad), ax = (a[1] - p[1]) * k, ay = a[0] - p[0], dx = (b[1] - a[1]) * k, dy = b[0] - a[0];
    const L = dx * dx + dy * dy, t = L ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L)) : 0;
    return Math.hypot(ax + t * dx, ay + t * dy) * rad * R;
  }
  function nearLine(p, line, m) {
    for (let i = 1; i < line.length; i++) if (toSegment(p, line[i - 1], line[i]) <= m) return true;
    return false;
  }
  // Point at a distance along the route
  function at(r, d) {
    let i = 1; while (i < r.cum.length - 1 && r.cum[i] < d) i++;
    const a = r.pts[i - 1], b = r.pts[i], L = r.cum[i] - r.cum[i - 1], t = L ? Math.max(0, Math.min(1, (d - r.cum[i - 1]) / L)) : 0;
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  }
  function overlap(a, b) {
    let n = 0, hit = 0;
    for (let d = 100; d < a.len; d += 200) { n++; if (nearLine(at(a, d), b.pts, 50)) hit++; }
    return n ? hit / n : 1;
  }
  const same = (a, b) => overlap(a, b) > .95 && overlap(b, a) > .95;

  function parse(raw, trafficOn, s) {
    const m = raw.summary, pts = raw.legs.flatMap(l => l.points.map(p => [p.latitude, p.longitude])), cum = cumulative(pts);
    const live = trafficOn ? m.travelTimeInSeconds : (m.liveTrafficIncidentsTravelTimeInSeconds ?? m.travelTimeInSeconds);
    const empty = m.noTrafficTravelTimeInSeconds ?? m.travelTimeInSeconds - (m.trafficDelayInSeconds || 0);
    const normal = s.normal === 'usual' ? (m.historicTrafficTravelTimeInSeconds ?? empty) : empty;
    const secs = (raw.sections || []).map(x => ({ type: x.sectionType, a: x.startPointIndex, b: x.endPointIndex, delay: x.delayInSeconds || 0, kind: x.simpleCategory }));
    const mw = secs.filter(x => x.type === 'MOTORWAY'), traffic = secs.filter(x => x.type === 'TRAFFIC');
    return {
      raw, pts, cum, len: cum[cum.length - 1], live, normal, mw, traffic,
      mwM: mw.reduce((t, x) => t + cum[x.b] - cum[x.a], 0),
      steps: (raw.guidance?.instructions || []).map(i => ({ d: i.routeOffsetInMeters, text: i.message || '', street: i.street || (i.roadNumbers || [])[0] || '', man: i.maneuver }))
    };
  }
  const isHwy = r => r.mwM >= 1500;
  const onHwy = (r, x) => r.mw.some(m => { const i = Math.floor((x.a + x.b) / 2); return i >= m.a && i <= m.b; });
  const busy = (r, s) => r.traffic.filter(x => !onHwy(r, x) && x.delay >= s.busySec);
  const busyDelay = (r, s) => busy(r, s).reduce((t, x) => t + x.delay, 0);

  const box = (pts, padM) => {
    const la = pts.map(p => p[0]), lo = pts.map(p => p[1]), p = padM / R / rad, q = p / Math.cos(la[0] * rad);
    return { southWestCorner: { latitude: Math.min(...la) - p, longitude: Math.min(...lo) - q }, northEastCorner: { latitude: Math.max(...la) + p, longitude: Math.max(...lo) + q } };
  };
  const inBox = (p, b) => p[0] >= b.southWestCorner.latitude && p[0] <= b.northEastCorner.latitude && p[1] >= b.southWestCorner.longitude && p[1] <= b.northEastCorner.longitude;
  const spotBoxes = (s, o, d) => s.spots.map(p => box([[p.lat, p.lon]], 60)).filter(b => !inBox(o, b) && !inBox(d, b)).slice(0, 4);
  // Small boxes along the busy stretches, worst first. TomTom takes 10 at most.
  function busyBoxes(r, s, room, lead) {
    const list = busy(r, s).sort((x, y) => y.delay - x.delay), total = list.reduce((t, x) => t + r.cum[x.b] - r.cum[x.a], 0);
    const step = Math.max(150, Math.min(400, total / Math.max(1, room))), out = [];
    // Ramps: from the last turn before the highway, and up to the first turn after it
    const ramps = r.mw.flatMap(m => {
      const on = r.cum[m.a], off = r.cum[m.b], p = r.steps.filter(x => x.d < on - 50).pop(), t = r.steps.find(x => x.d > off + 50);
      return [{ a: p && p.d > on - 1500 ? p.d : on, b: on }, { a: off, b: t && t.d < off + 1500 ? t.d : off }];
    });
    for (const x of list) for (let d = r.cum[x.a]; d < r.cum[x.b] - 5 && out.length < room; d += step) {
      const e = Math.min(d + step, r.cum[x.b]), p = [at(r, d), at(r, (d + e) / 2), at(r, e)];
      for (let i = x.a; i <= x.b; i++) if (r.cum[i] > d && r.cum[i] < e) p.push(r.pts[i]);
      if (ramps.some(x => e > x.a - lead && d < x.b + lead)) continue;   // leave room to get on and off the highway
      const b = box(p, 12);
      if (dist(p[1], r.pts[0]) < 200 || dist(p[1], r.pts[r.pts.length - 1]) < 200) continue;   // never box in the start or the end
      if (r.mw.some(m => { for (let i = m.a; i <= m.b; i++) if (inBox(r.pts[i], b)) return true; })) continue; // never block the highway itself
      out.push(b);
    }
    return out;
  }
  const fastest = l => l.reduce((a, b) => b.live < a.live ? b : a);
  const mins = x => Math.round(x / 60);

  // api.route({from,to,traffic,avoid,alts,body}) resolves to TomTom's list of routes
  async function plan(from, to, settings, api) {
    const s = { ...DEFAULTS, ...settings }, base = ['unpavedRoads', ...(s.tolls ? ['tollRoads'] : [])];
    const spots = spotBoxes(s, from, to), bodyOf = b => b.length ? { avoidAreas: { rectangles: b } } : null;
    const ask = async (o) => (await api.route({ from, to, traffic: true, avoid: base, alts: 0, body: bodyOf(spots), ...o })).map(r => parse(r, o.traffic !== false, s));
    const quiet = p => p.catch(e => { if (e.fatal) throw e; return []; });

    const [now, norm] = await Promise.all([ask({ alts: 2 }), quiet(ask({ traffic: false }))]);
    const pool = [...now];
    let usual = norm[0] ? now.find(r => same(r, norm[0])) : now[0];
    if (!usual) {
      usual = norm[0];
      if (!usual.traffic.length) {   // ask for that same road again with live traffic on it
        const again = await quiet(ask({ body: { supportingPoints: usual.pts.map(p => ({ latitude: p[0], longitude: p[1] })) } }));
        if (again[0] && same(again[0], usual)) usual = again[0];
      }
      pool.push(usual);
    }
    const considered = [], note = (name, r) => { if (r && !considered.some(c => c.r === r || same(c.r, r))) considered.push({ name, r }); };
    let pick, why, slow = 0, hw = null, back = null;
    if (isHwy(usual)) {
      hw = fastest(pool.filter(isHwy));
      slow = hw.live - usual.normal;
      pick = hw; why = 'highway-ok';
      note('Highway', hw);
      if (slow > s.slowMin * 60) {
        const b = await quiet(ask({ avoid: [...base, 'motorways'], alts: 2 })), off = [...b, ...pool].filter(r => !isHwy(r));
        back = off.length ? fastest(off) : null;
        if (back) note('Back roads', back);
        if (back && back.live <= hw.live - s.minSave * 60) { pick = back; why = 'back-roads'; } else why = 'back-no-better';
      }
    } else {
      pick = fastest(pool); slow = pick.live - usual.normal; why = 'local'; note('Main way', pick);
    }
    // Off the highway: go around the busy main roads
    const before = pick; let sideTried = false, boxes = [], lead = 150;
    if (s.side) for (let go = 0; go < 3 && busy(pick, s).length; go++) {
      const more = busyBoxes(pick, s, 10 - spots.length - boxes.length, lead);
      if (more.length) {
        sideTried = true;
        const got = (await quiet(ask({ avoid: isHwy(before) ? base : [...base, 'motorways'], alts: 2, body: bodyOf([...spots, ...boxes, ...more]) })))
          .filter(r => !isHwy(before) || r.mwM >= before.mwM * .5);
        const c = got.length ? fastest(got) : null;
        if (c && c.live <= before.live + s.sideExtra * 60 && busyDelay(c, s) <= busyDelay(pick, s) * .6) { pick = c; boxes.push(...more); continue; }
      }
      if (lead > 150) break;
      lead = 600;   // second try: stay on the main road a little longer after the exit
    }
    const sideUsed = pick !== before;
    if (sideUsed) note('Side streets', pick);
    return { pick, why, slow, hw, back, usual, before, sideUsed, sideTried, sideCost: pick.live - before.live,
      skipped: sideUsed ? busy(before, s).length : 0, left: busy(pick, s).length, considered, at: Date.now(), from, to, s };
  }

  function explain(p) {
    const n = m => `${m} min`, slow = Math.max(0, mins(p.slow)), save = p.back ? mins(p.hw.live - p.back.live) : 0;
    let head, line;
    if (p.why === 'highway-ok') { head = 'Take the highway'; line = slow < 1 ? 'It’s running normally.' : `It’s only ${n(slow)} slower than normal.`; }
    else if (p.why === 'back-roads') { head = 'Take the back roads'; line = `The highway is ${n(slow)} slower than normal. Back roads save you ${n(save)}.`; }
    else if (p.why === 'back-no-better') { head = 'Stay on the highway'; line = `It’s ${n(slow)} slower than normal, but the back roads ${!p.back ? 'don’t connect' : save < 0 ? `would take ${n(-save)} longer` : save < 1 ? 'are no faster' : `only save ${n(save)}`}.`; }
    else { head = 'Take the local roads'; line = slow < 1 ? 'Roads are running normally.' : `Roads are ${n(slow)} slower than normal.`; }
    let side = '';
    if (p.sideUsed) {
      const c = mins(p.sideCost), t = x => x < 45 ? 'almost none' : n(Math.max(1, mins(x)));
      side = `Side streets cut the crawling on busy roads from ${t(busyDelay(p.before, p.s))} to ${t(busyDelay(p.pick, p.s))}${c > 0 ? `, and take ${n(c)} more overall` : c < 0 ? `, and save ${n(-c)} overall` : ', at no extra time'}.`;
    }
    else if (p.sideTried) side = `No side-street way around the busy stretch${p.left === 1 ? '' : 'es'} within your limit.`;
    return { head, line, side };
  }

  // Pins that hold Google Maps to our route: only where it leaves the usual way, off the highway, between turns
  function pins(p) {
    const r = p.pick, out = [];
    if (r === p.usual) return out;
    const runs = []; let cur = null;
    for (let d = 300; d < r.len - 300; d += 50) {
      const pt = at(r, d), hwy = r.mw.some(m => d >= r.cum[m.a] - 150 && d <= r.cum[m.b] + 150);
      if (!hwy && !nearLine(pt, p.usual.pts, 60)) { if (cur && d - cur.b <= 50) cur.b = d; else runs.push(cur = { a: d, b: d }); }
    }
    const use = runs.filter(x => x.b - x.a >= 100), total = use.reduce((t, x) => t + x.b - x.a, 0);
    if (!total) return out;
    const n = Math.max(1, Math.min(p.s.pins, Math.round(total / 1500) || 1)), turns = r.steps.map(x => x.d);
    for (let i = 0; i < n; i++) {
      let want = total * (i + .5) / n, run = use[0];
      for (run of use) { if (want <= run.b - run.a) break; want -= run.b - run.a; }
      const c = run.a + want, w = Math.min(600, total / n / 2); let best = c, far = -1;
      for (let d = Math.max(run.a, c - w); d <= Math.min(run.b, c + w); d += 20) {
        const gap = Math.min(150, ...turns.map(t => Math.abs(t - d)));
        if (gap > far + 1) { far = gap; best = d; }
      }
      out.push(at(r, best));
    }
    return out;
  }
  function googleUrl(p) {
    const f = x => x[0].toFixed(6) + ',' + x[1].toFixed(6), w = pins(p);
    return 'https://www.google.com/maps/dir/?api=1&destination=' + encodeURIComponent(f(p.to)) + '&travelmode=driving&dir_action=navigate'
      + (w.length ? '&waypoints=' + encodeURIComponent(w.map(f).join('|')) : '');
  }

  // Our own traffic data: average speed by road spot (about 150 m), direction and time of day
  function summarize(points) {
    const cells = new Map(); let m = 0, t = 0; const drives = new Set();
    points.forEach((p, i) => {
      drives.add(p.d);
      const q = points[i - 1], gap = q && q.d === p.d ? (p.t - q.t) / 1000 : 0;
      if (gap > 0 && gap < 30) { m += dist([q.la, q.lo], [p.la, p.lo]); t += gap; }
      const w = new Date(p.t), k = [Math.round(p.la / .00135), Math.round(p.lo / .0019), p.h == null ? '-' : Math.round(p.h / 45) % 8, w.getDay() % 6 ? 'weekday' : 'weekend', w.getHours()].join('|');
      const c = cells.get(k) || { n: 0, sum: 0, la: p.la, lo: p.lo }; c.n++; c.sum += p.s; cells.set(k, c);
    });
    return { drives: drives.size, km: m / 1000, hours: t / 3600, kmh: t ? m / t * 3.6 : 0, cells };
  }
  return { DEFAULTS, plan, explain, pins, googleUrl, summarize, busy, busyDelay, isHwy, dist, at, mins, nearLine, inBox, box, parse };
})();
if (typeof module !== 'undefined') module.exports = Engine;
