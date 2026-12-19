// An invented city that answers in TomTom's format, so the rules can be tried with no key.
const Sample = (() => {
  const O = [43.742, -79.512], DY = -.0062, DX = .0078, COLS = 10, ROWS = 14;
  const main = { c: [0, 4, 8], r: [0, 4, 9, 13] };
  const cn = ['Ridge Rd', 'Fern Ave', 'Alder St', 'Poplar Ave', 'Mill Rd', 'Cedar St', 'Maple Ave', 'Birch St', 'Station Rd', 'Elm St'];
  const rn = ['North Line', 'First St', 'Second St', 'Third St', 'Market St', 'Fifth St', 'Sixth St', 'Seventh St', 'Eighth St', 'Queen Line', 'Tenth St', 'Lake St', 'Dock St', 'Shore Rd'];
  const node = {}, edges = [], adj = {};
  const pos = (c, r) => [O[0] + DY * r + DX * .12 * c, O[1] + DX * c + .0011 * r + (r > 6 ? .0006 * (r - 6) : 0)];
  const add = (a, b, name, cls, kmh) => { const e = { a, b, name, cls, kmh, i: edges.length }; edges.push(e); (adj[a] ??= []).push([b, e]); (adj[b] ??= []).push([a, e]); };
  for (let c = 0; c < COLS; c++) for (let r = 0; r < ROWS; r++) node[`${c},${r}`] = pos(c, r);
  for (let c = 0; c < COLS; c++) for (let r = 0; r < ROWS; r++) {
    const mc = main.c.includes(c), mr = main.r.includes(r);
    if (r < ROWS - 1) add(`${c},${r}`, `${c},${r + 1}`, cn[c], mc ? 'main' : 'side', mc ? 52 : 31);
    if (c < COLS - 1) add(`${c},${r}`, `${c + 1},${r}`, rn[r], mr ? 'main' : 'side', mr ? 52 : 31);
  }
  const H = []; for (let i = 0; i <= 26; i++) { const r = i / 2, p = pos(5.5 + 1.1 * Math.sin(r / 3.2), r); node['h' + i] = [p[0] - .0017, p[1]]; H.push('h' + i); }
  for (let i = 1; i < H.length; i++) add(H[i - 1], H[i], 'the Parkway', 'hwy', 98);
  const ramp = (h, n) => add(h, n, 'the ramp', 'ramp', 50);
  ramp('h1', '4,0'); ramp('h9', '7,4'); ramp('h17', '4,9'); ramp('h25', '4,13');
  const from = node['1,0'], to = node['2,12'], toName = 'Work (sample)';
  let scene = 'jam';
  const live = e => {
    const r = +(e.a[0] === 'h' ? e.a.slice(1) / 2 : e.a.split(',')[1]), c = +e.a.split(',')[0];
    if (e.cls === 'hwy') return scene === 'clear' || scene === 'mains' ? 92 : r > 1 && r < 12 ? 19 : 70;
    if (e.cls !== 'main') return scene === 'all' ? e.kmh * .42 : e.kmh;
    if (scene === 'all') return e.kmh * .2;
    if (scene === 'clear') return e.kmh * .95;
    if (scene === 'mains') return 21;
    const col = e.a.split(',')[0] === e.b.split(',')[0];
    if (col && c === 0 && r >= 5 && r < 8) return 15;
    if (col && c === 4 && r >= 9) return 12;
    if (col && c === 4 && r >= 4 && r < 7) return 16;
    if (!col && r === 13 && c < 4) return 14;
    return e.kmh * .9;
  };
  const len = e => Engine.dist(node[e.a], node[e.b]), secs = (e, t) => len(e) / ((t ? live(e) : e.kmh) / 3.6) + (e.cls === 'side' ? 4 : e.cls === 'main' ? 5 : 0);
  function solve(traffic, noHwy, rects, penal) {
    const near = p => Object.keys(node).reduce((a, b) => Engine.dist(node[b], p) < Engine.dist(node[a], p) ? b : a);
    const s = near(from), g = near(to), D = { [s]: 0 }, prev = {}, open = new Set([s]), done = new Set();
    const blocked = e => rects.some(b => { for (let t = 0; t <= 1; t += .05) { const p = [0, 1].map(k => node[e.a][k] + (node[e.b][k] - node[e.a][k]) * t); if (Engine.inBox(p, b)) return true; } });
    const bad = rects.length ? new Set(edges.filter(blocked)) : new Set();
    while (open.size) {
      const u = [...open].reduce((a, b) => D[b] < D[a] ? b : a); if (u === g) break; open.delete(u); done.add(u);
      for (const [v, e] of adj[u]) {
        if (done.has(v) || bad.has(e) || (noHwy && e.cls === 'hwy')) continue;
        const turn = prev[u] && prev[u].e.name !== e.name ? 6 : 0, d = D[u] + (secs(e, traffic) + turn) * (penal?.has(e) ? 1.5 : 1);
        if (!(d >= D[v])) { D[v] = d; prev[v] = { u, e }; open.add(v); }
      }
    }
    if (!prev[g]) return null;
    const path = []; for (let n = g; n !== s; n = prev[n].u) path.unshift({ from: prev[n].u, to: n, e: prev[n].e });
    return path;
  }
  function shape(path, traffic) {
    const pts = [node[path[0].from], ...path.map(x => node[x.to])], P = p => ({ latitude: p[0], longitude: p[1] }), turns = path.filter((x, i) => i && path[i - 1].e.name !== x.e.name).length * 6;
    const sum = t => Math.round(path.reduce((a, x) => a + secs(x.e, t), 0) + turns), sections = [], ins = [];
    const runs = (test, make) => { let a = -1; for (let i = 0; i <= path.length; i++) { const ok = i < path.length && test(path[i].e) && (a < 0 || path[i].e.name === path[a].e.name); if (ok && a < 0) a = i; else if (!ok && a >= 0) { sections.push({ startPointIndex: a, endPointIndex: i, ...make(path.slice(a, i)) }); a = i < path.length && test(path[i].e) ? i : -1; } } };
    runs(e => e.cls === 'hwy', () => ({ sectionType: 'MOTORWAY' }));
    if (traffic) runs(e => live(e) < e.kmh * .6, p => ({ sectionType: 'TRAFFIC', simpleCategory: 'JAM', delayInSeconds: Math.round(p.reduce((a, x) => a + secs(x.e, 1) - secs(x.e, 0), 0)) }));
    let off = 0;
    path.forEach((x, i) => {
      const a = pts[i - 1], b = pts[i], c = pts[i + 1], brg = (p, q) => Math.atan2((q[1] - p[1]) * .72, q[0] - p[0]) * 180 / Math.PI;
      if (!i) ins.push({ routeOffsetInMeters: 0, maneuver: 'DEPART', street: x.e.name, message: `Leave on ${x.e.name}` });
      else if (path[i - 1].e.name !== x.e.name) {
        const t = ((brg(b, c) - brg(a, b) + 540) % 360) - 180, side = t > 0 ? 'right' : 'left';
        const m = x.e.cls === 'hwy' ? ['ENTER_MOTORWAY', `Join ${x.e.name}`] : x.e.cls === 'ramp' && path[i - 1].e.cls === 'hwy' ? ['TAKE_EXIT', 'Take the exit'] : ['TURN_' + side.toUpperCase(), `Turn ${side} onto ${x.e.name}`];
        ins.push({ routeOffsetInMeters: Math.round(off), maneuver: m[0], street: x.e.name, message: m[1] });
      }
      off += len(x.e);
    });
    ins.push({ routeOffsetInMeters: Math.round(off), maneuver: 'ARRIVE', street: '', message: 'You have arrived' });
    return { summary: { travelTimeInSeconds: sum(traffic), noTrafficTravelTimeInSeconds: sum(false), historicTrafficTravelTimeInSeconds: Math.round(sum(false) * 1.15), liveTrafficIncidentsTravelTimeInSeconds: sum(true) }, legs: [{ points: pts.map(P) }], sections, guidance: { instructions: ins } };
  }
  async function route({ traffic, avoid, alts, body }) {
    if (body?.supportingPoints) return [];
    const rects = body?.avoidAreas?.rectangles || [], no = avoid.includes('motorways'), out = [];
    let p = solve(traffic, no, rects); if (!p) throw Object.assign(new Error('NO_ROUTE'), { code: 'NO_ROUTE' });
    out.push(shape(p, traffic));
    for (let i = 0, pen = new Set(p.map(x => x.e)); i < alts; i++) { const q = solve(traffic, no, rects, pen); if (q) { out.push(shape(q, traffic)); q.forEach(x => pen.add(x.e)); } }
    return out;
  }
  return { route, edges, node, live, from, to, toName, setScene: s => scene = s, getScene: () => scene };
})();
if (typeof module !== 'undefined') module.exports = Sample;
