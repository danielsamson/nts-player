// The NTS map: shows make the places, artists make it interesting.
//   Zones and neighbourhoods are named areas, grouped by what their shows play.
//   ■ a show (its artwork up close): where you listen.
//   ○ an artist: lives where they're played most, linked to the shows that play them.
// Step in and out (zone › neighbourhood › show or artist) with the trail and the side panel;
// drag and scroll work too. It opens on what you're listening to. From charts/map.json.

const NtsMap = (() => {
  let box = null, cv = null, ctx = null, panel = null, data = null, opener = null;
  let view = { x: 0.5, y: 0.5, z: 1 }, target = null;
  let at = { zone: -1, sub: -1, show: -1, artist: -1 };     // where you are
  let hover = null;                                           // { kind: 'show'|'artist'|'zone', i }
  let raf = 0, t0 = 0, dirty = true, nowShow = -1;
  let onAir = [], follows = new Set();
  let showsIn = { zone: [], sub: [] }, artistsIn = { zone: [], sub: [] };
  let yi = -1, playTimer = 0;
  let nowArtists = [], nowSig = '', nowIndex = null;           // the artist(s) of the track playing, on the map
  const visited = new Set();                                   // neighbourhoods Drift has taken you to
  // You: the tracks you've heard (History › Tracks, kept on this computer) laid over the map
  let mineOn = false, mine = null, mineTop = new Set();           // { artists: Map(ai -> plays), shows: Map(i -> plays), zones: [plays], total }
  async function loadMine() {
    const heard = await Heard.list().catch(() => []);
    if (!data) return;
    const byName = new Map(data.artists.map((r, i) => [Chart.norm(r[0]), i]));
    const index = nowIndex || new Map(data.shows.map((r, i) => [r[0], i]));
    const artists = new Map(), shows = new Map(), zones = data.zones.map(() => 0);
    for (const h of heard) {
      let first = null;
      for (const a of String(h.artist || '').split(/\s*(?:,|&|\bx\b|\bfeat\.?|\bft\.?)\s*/i)) {
        const ai = byName.get(Chart.norm(a));
        if (ai != null) { artists.set(ai, (artists.get(ai) || 0) + 1); if (first == null) first = ai; }
      }
      // which zone it counts for: the show's, or (a show not on the map, or live) the artist's
      const si = index.get(h.show);
      if (si != null) { shows.set(si, (shows.get(si) || 0) + 1); zones[S(si)[3]]++; }
      else if (first != null) zones[A(first)[3]]++;
    }
    mine = { artists, shows, zones, total: heard.length };
    mineTop = new Set([...artists].sort((a, b) => b[1] - a[1]).slice(0, 60).map(([ai]) => ai));
    dirty = true;
  }
  function setMine(on) {
    mineOn = on;
    box.querySelector('.ntsmap__you')?.setAttribute('aria-pressed', String(on));
    if (on && !mine) loadMine().then(() => { if (mineOn) render(); });
    render();
  }
  // somewhere you haven't been: a show still on air in a zone you've never heard
  async function driftAway(btn) {
    const never = data.zones.map((_, z) => z).filter((z) => !(mine?.zones[z] > 0));
    const pool = (never.length ? never : data.zones.map((_, z) => z).sort((a, b) => mine.zones[a] - mine.zones[b]).slice(0, 3))
      .flatMap((z) => showsIn.zone[z]).filter((i) => data.active?.includes(S(i)[0]) && !mine?.shows.has(i));
    if (!pool.length) return;
    const i = pool[Math.floor(Math.random() * pool.length)];
    goShow(i);
    status(`Somewhere you haven’t been: ${subName(S(i)[4])}, in ${zoneName(S(i)[3])}`);
    await playLatest(S(i)[0], btn);
  }                                // the year you're looking at (-1: all of them)
  // activity in the year you're looking at: episodes for a show, shows for an artist
  const eps = (i) => (yi < 0 ? 1 : data.showYear?.[i]?.[yi] || 0);
  const aShows = (a) => (yi < 0 ? A(a)[5] : data.artistYear?.[a]?.[yi] || 0);
  const yearName = () => (yi < 0 ? 'all years' : String(data.years[yi]));
  // artists of a zone or neighbourhood, most played (that year) first
  const ranked = (list) => (yi < 0 ? list : list.filter((a) => aShows(a) > 0).sort((p, q) => aShows(q) - aShows(p)));
  const activeIn = (list) => list.filter((i) => eps(i) > 0).length;
  const pics = new Map();
  const PANEL = 340;
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const dpr = () => Math.min(2, window.devicePixelRatio || 1);
  const S = (i) => data.shows[i], A = (i) => data.artists[i];
  const showName = (i) => data.info?.[S(i)[0]]?.[0] || S(i)[0].replace(/-/g, ' ');
  const zoneName = (z) => data.zones[z][4], subName = (s) => data.subs[s][5];
  const picUrl = (slug, size = 200) => String(data.info?.[slug]?.[1] || '').replace(/\/\/media\d?\.ntslive\.co\.uk\/resize\/\d+x\d+\//, `//media.ntslive.co.uk/resize/${size}x${size}/`);

  // ---- geometry: the map area is the canvas minus the panel ----
  const area = () => ({ w: Math.max(200, cv.clientWidth - (cv.clientWidth > 760 ? PANEL : 0)), h: cv.clientHeight });
  const scale = () => Math.min(area().w, area().h) * view.z;
  const toScreen = (x, y) => [(x - view.x) * scale() + area().w / 2, (y - view.y) * scale() + area().h / 2];
  const toMap = (sx, sy) => [(sx - area().w / 2) / scale() + view.x, (sy - area().h / 2) / scale() + view.y];
  const fly = (x, y, z) => { target = { x, y, z: Math.max(0.8, Math.min(16, z)) }; dirty = true; };
  function fit(points, pad = 0.75) {
    if (!points.length) return;
    const xs = points.map((p) => p[0]), ys = points.map((p) => p[1]);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    const span = Math.max(x1 - x0, y1 - y0, 0.02);
    fly((x0 + x1) / 2, (y0 + y1) / 2, pad / span);
  }
  function spanOf(list) {
    if (!list?.length) return 0.1;
    const xs = list.map((i) => S(i)[1]), ys = list.map((i) => S(i)[2]);
    return Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys), 0.02);
  }

  // ---- where you are ----
  const level = () => (at.show >= 0 || at.artist >= 0 ? 3 : at.sub >= 0 ? 2 : at.zone >= 0 ? 1 : 0);
  function goOverview() { at = { zone: -1, sub: -1, show: -1, artist: -1 }; fly(0.5, 0.5, 1); render(); }
  function goZone(z) { at = { zone: z, sub: -1, show: -1, artist: -1 }; fit(showsIn.zone[z].map((i) => [S(i)[1], S(i)[2]])); render(); }
  function goSub(s) { at = { zone: data.subs[s][4], sub: s, show: -1, artist: -1 }; fit(showsIn.sub[s].map((i) => [S(i)[1], S(i)[2]]), 0.6); render(); }
  function goShow(i) {
    at = { zone: S(i)[3], sub: S(i)[4], show: i, artist: -1 };
    fly(S(i)[1], S(i)[2], Math.max(view.z, 0.6 / spanOf(showsIn.sub[S(i)[4]])));
    render();
  }
  function goArtist(a) {
    at = { zone: A(a)[3], sub: A(a)[4], show: -1, artist: a };
    // framed with the shows that play them in their own zone (all of them would often be the whole map)
    const near = A(a)[6].filter((i) => S(i)[3] === A(a)[3]).slice(0, 5);
    fit([[A(a)[1], A(a)[2]], ...(near.length ? near : A(a)[6].slice(0, 2)).map((i) => [S(i)[1], S(i)[2]])], 0.55);
    render();
  }
  function up() {
    if (at.show >= 0 || at.artist >= 0) goSub(at.sub);
    else if (at.sub >= 0) goZone(at.zone);
    else if (at.zone >= 0) goOverview();
    else close();
  }

  // ---- drawing ----
  let field = null, fieldKey = '';
  function drawField(time) {
    const { w: W, h: H } = area();
    const w = Math.ceil(W / 4), h = Math.ceil(H / 4);
    if (!field) field = document.createElement('canvas');
    if (field.width !== w || field.height !== h) { field.width = w; field.height = h; fieldKey = ''; }
    const lit = hover?.kind === 'zone' ? hover.i : at.zone;
    const key = `${view.x.toFixed(4)},${view.y.toFixed(4)},${view.z.toFixed(3)},${w},${h},${lit},${yi},${mineOn && mine ? mine.total : '-'},${Math.floor(time / 120)}`;
    if (key !== fieldKey) {
      fieldKey = key;
      const f = field.getContext('2d');
      f.clearRect(0, 0, w, h);
      const r = Math.max(6, Math.min(60, 0.03 * scale() / 4));
      f.globalCompositeOperation = 'lighter';
      // You: the glow is where you've listened (the shows and artists you've heard), not everything
      if (mineOn && mine) {
        const blob = (x, y, a, rr) => {
          const [sx, sy] = toScreen(x, y);
          const g = f.createRadialGradient(sx / 4, sy / 4, 0, sx / 4, sy / 4, rr);
          g.addColorStop(0, `rgba(255,255,255,${a})`); g.addColorStop(1, 'rgba(255,255,255,0)');
          f.fillStyle = g; f.fillRect(sx / 4 - rr, sy / 4 - rr, rr * 2, rr * 2);
        };
        mine.shows.forEach((n, i) => blob(S(i)[1], S(i)[2], Math.min(0.5, 0.12 + n * 0.04), r * 2.2));
        mine.artists.forEach((n, ai) => blob(A(ai)[1], A(ai)[2], Math.min(0.35, 0.08 + n * 0.03), r * 1.6));
      } else data.shows.forEach(([, x, y, zone], i) => {
        const e = eps(i);
        if (!e) return;
        const [sx, sy] = toScreen(x, y);
        const br = 1 + 0.12 * Math.sin(time / 2600 + zone * 1.7);
        const strength = yi < 0 ? 1 : Math.min(1.6, 0.4 + e / 10);       // busier shows glow more that year
        const a = (lit >= 0 ? (zone === lit ? 0.12 : 0.025) : 0.06) * strength;
        const g = f.createRadialGradient(sx / 4, sy / 4, 0, sx / 4, sy / 4, r * br);
        g.addColorStop(0, `rgba(255,255,255,${a})`); g.addColorStop(1, 'rgba(255,255,255,0)');
        f.fillStyle = g; f.fillRect(sx / 4 - r * br, sy / 4 - r * br, r * br * 2, r * br * 2);
      });
    }
    ctx.save();
    ctx.globalAlpha = Math.max(0.25, Math.min(1, 1.6 - view.z * 0.12));
    ctx.filter = 'blur(6px)';
    ctx.drawImage(field, 0, 0, W, H);
    ctx.restore();
  }

  // in focus: everything at the top; otherwise the zone or neighbourhood you're in
  const inFocus = (zone, sub) => (at.sub >= 0 ? sub === at.sub : at.zone >= 0 ? zone === at.zone : true);

  function draw(time) {
    const { w: W, h: H } = area();
    ctx.setTransform(dpr(), 0, 0, dpr(), 0, 0);
    ctx.fillStyle = '#000'; ctx.fillRect(0, 0, cv.clientWidth, cv.clientHeight);
    drawField(time);
    placed = [];
    const L = level(), s = scale();
    // what the selected (or hovered) show or artist is linked to
    const sel = new Set(), selA = new Set();
    const hs = hover?.kind === 'show' ? hover.i : -1, ha = hover?.kind === 'artist' ? hover.i : -1;
    const fa = ha >= 0 ? ha : at.artist;
    if (fa >= 0) A(fa)[6].forEach((i) => sel.add(i));
    if (at.show >= 0) { S(at.show)[6].forEach((a) => selA.add(a)); data.links.forEach(([i, j]) => { if (i === at.show) sel.add(j); if (j === at.show) sel.add(i); }); }
    const line = (a, b, alpha) => { ctx.strokeStyle = `rgba(255,255,255,${alpha})`; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke(); };
    if (fa >= 0) { const p = toScreen(A(fa)[1], A(fa)[2]); A(fa)[6].forEach((i) => line(p, toScreen(S(i)[1], S(i)[2]), 0.55)); }
    if (at.show >= 0) {
      const p = toScreen(S(at.show)[1], S(at.show)[2]);
      S(at.show)[6].forEach((a) => line(p, toScreen(A(a)[1], A(a)[2]), 0.55));
      ctx.setLineDash([3, 4]);
      data.links.forEach(([i, j]) => { if (i === at.show || j === at.show) { const o = i === at.show ? j : i; line(p, toScreen(S(o)[1], S(o)[2]), 0.3); } });
      ctx.setLineDash([]);
    }

    // the selected show's episodes, where each one landed; the furthest out are dated
    if (at.show >= 0 && range?.i === at.show && range.eps.length) {
      const c = toScreen(range.centre[0], range.centre[1]);
      ctx.strokeStyle = 'rgba(255,255,255,.35)'; ctx.setLineDash([2, 3]);
      ctx.beginPath(); ctx.arc(c[0], c[1], range.spread * scale(), 0, 7); ctx.stroke();          // its usual range
      ctx.setLineDash([]);
      range.eps.forEach((e) => {
        const p = toScreen(e.x, e.y);
        const far = e.rank >= 0.8;
        line(c, p, far ? 0.5 : 0.15);
        const r = far ? 5 : 3;
        ctx.save(); ctx.translate(p[0], p[1]); ctx.rotate(Math.PI / 4);
        ctx.fillStyle = far ? '#fff' : 'rgba(255,255,255,.6)'; ctx.fillRect(-r, -r, r * 2, r * 2);
        ctx.restore();
        if (far || e === hoverEp) showLabel(p[0], p[1] + 14, e.date, e === hoverEp);
        if (e === hoverEp) { ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(p[0], p[1], 10, 0, 7); ctx.stroke(); }
      });
    }

    // ■ shows
    const tile = Math.min(56, Math.max(3, 0.009 * s));
    data.shows.forEach(([slug, x, y, zone, sub, w], i) => {
      const [sx, sy] = toScreen(x, y);
      if (sx < -40 || sx > W + 40 || sy < -40 || sy > H + 40) return;
      const heard = mineOn && mine?.shows.has(i);
      const strong = i === at.show || i === hs || sel.has(i) || i === nowShow || heard;
      const off = !eps(i) || (mineOn && !heard);             // not on air that year / not one you've heard
      const dim = !strong && (off || !inFocus(zone, sub));
      const size = tile >= 20 ? tile : Math.max(3, Math.min(tile, 2.5 + w / 3));
      ctx.globalAlpha = dim ? (off ? 0.07 : 0.18) : 1;
      const im = size >= 20 && !dim ? (target ? pics.get(slug) : pic(slug)) : null;
      if (im?.complete && im.naturalWidth) ctx.drawImage(im, sx - size / 2, sy - size / 2, size, size);
      else { ctx.fillStyle = strong ? '#fff' : 'rgba(255,255,255,.7)'; ctx.fillRect(sx - size / 2, sy - size / 2, size, size); }
      if (strong) { ctx.strokeStyle = '#fff'; ctx.lineWidth = i === at.show ? 2 : 1; ctx.strokeRect(sx - size / 2 - 3, sy - size / 2 - 3, size + 6, size + 6); }
      ctx.globalAlpha = 1;
    });

    // ○ artists: the ones that define where you are; more as you get closer
    const close2 = L >= 2 || view.z > 5;
    data.artists.forEach(([name, x, y, zone, sub, n], ai) => {
      const heardA = mineOn && mine?.artists.has(ai);
      // You: the artists you've heard, all of them at the top (your most heard first if they crowd)
      const strong = ai === at.artist || ai === ha || selA.has(ai) || (heardA && (L >= 1 ? inFocus(zone, sub) : mineTop.has(ai)));
      if (mineOn && !strong) return;                          // You: only the artists you've heard
      if (!strong) {
        if (!(L >= 1 || view.z > 2.2) || !inFocus(zone, sub) || !aShows(ai)) return;
        const rank = ranked(close2 ? artistsIn.sub[sub] : artistsIn.zone[zone]).indexOf(ai);
        if (rank < 0 || rank >= (close2 ? 14 : 10)) return;
      }
      const [sx, sy] = toScreen(x, y);
      if (sx < -60 || sx > W + 60 || sy < -30 || sy > H + 30) return;
      const r = 4 + Math.min(6, Math.sqrt(yi < 0 ? n : aShows(ai) * 4) / 2);
      ctx.fillStyle = '#000'; ctx.beginPath(); ctx.arc(sx, sy, r, 0, 7); ctx.fill();
      ctx.strokeStyle = '#fff'; ctx.lineWidth = strong ? 2.5 : 1.5; ctx.beginPath(); ctx.arc(sx, sy, r, 0, 7); ctx.stroke();
      if (strong) { ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(sx, sy, Math.max(1, r - 3), 0, 7); ctx.fill(); }
      artistLabel(sx + r + 5, sy, name, strong);
    });

    // you're listening here (the show, and the artist of the track playing); live now; shows you follow
    if (nowShow >= 0) { const [sx, sy] = toScreen(S(nowShow)[1], S(nowShow)[2]); tag(sx, sy - Math.max(tile, 8) / 2 - 16, 'YOU’RE LISTENING'); }
    nowArtists.forEach((ai) => {
      const [sx, sy] = toScreen(A(ai)[1], A(ai)[2]);
      if (nowShow >= 0) { const p = toScreen(S(nowShow)[1], S(nowShow)[2]); ctx.setLineDash([2, 3]); line(p, [sx, sy], 0.7); ctx.setLineDash([]); }
      const pr = 9 + ((time % 1800) / 1800) * 14;
      ctx.strokeStyle = `rgba(255,255,255,${1 - (time % 1800) / 1800})`; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(sx, sy, pr, 0, 7); ctx.stroke();
      ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(sx, sy, 6, 0, 7); ctx.fill();
      tag(sx, sy - 22, `NOW: ${A(ai)[0].toUpperCase()}`);
    });
    const pulse = (time % 2400) / 2400;
    onAir.forEach(({ i, ch }) => {
      const [sx, sy] = toScreen(S(i)[1], S(i)[2]);
      ctx.strokeStyle = `rgba(255,255,255,${1 - pulse})`; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(sx, sy, 6 + pulse * 26, 0, 7); ctx.stroke();
      if (i !== nowShow) tag(sx, sy + Math.max(tile, 8) / 2 + 14, `LIVE ON NTS ${ch}`);
    });
    ctx.strokeStyle = 'rgba(255,255,255,.9)'; ctx.lineWidth = 1;
    follows.forEach((i) => { const [sx, sy] = toScreen(S(i)[1], S(i)[2]); ctx.beginPath(); ctx.arc(sx, sy, Math.max(tile, 6) / 2 + 6, 0, 7); ctx.stroke(); });

    // names of places: zones from the top, neighbourhoods inside, show names up close
    if (L === 0 && view.z < 2) data.zones.forEach(([x, y, , , name], z) => areaLabel(toScreen(x, y), name, 17, hover?.kind === 'zone' && hover.i === z));
    if (L >= 1 || view.z >= 2) data.subs.forEach(([x, y, , , zone, name], si) => {
      if (L >= 1 && !inFocus(zone, si) && at.zone !== zone) return;
      if (L >= 2 && si !== at.sub) return;
      areaLabel(toScreen(x, y), name, 13, false, L >= 2);
    });
    if (tile >= 20) data.shows.forEach(([, x, y, zone, sub], i) => {
      if (!inFocus(zone, sub) && i !== at.show) return;
      const [sx, sy] = toScreen(x, y);
      if (sx > 0 && sx < W && sy > 0 && sy < H) showLabel(sx, sy + tile / 2 + 10, showName(i), i === at.show || i === hs);
    });
    if (hs >= 0 && tile < 20) { const [sx, sy] = toScreen(S(hs)[1], S(hs)[2]); showLabel(sx, sy + 14, showName(hs), true); }
  }
  let placed = [];
  const free = (r) => !placed.some((p) => r[0] < p[2] && r[2] > p[0] && r[1] < p[3] && r[3] > p[1]);
  // areas: boxed capitals
  function areaLabel([x, y], text, size, lit, faint) {
    ctx.font = `700 ${size}px "NTS Condensed", "Arial Narrow", sans-serif`;
    const t = text.toUpperCase(), w = ctx.measureText(t).width;
    const r = [x - w / 2 - 6, y - size / 2 - 5, x + w / 2 + 6, y + size / 2 + 5];
    if (!free(r)) return; placed.push(r);
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.globalAlpha = faint ? 0.6 : 1;
    ctx.fillStyle = lit ? '#fff' : 'rgba(0,0,0,.8)'; ctx.fillRect(r[0], r[1], r[2] - r[0], r[3] - r[1]);
    ctx.strokeStyle = '#fff'; ctx.lineWidth = 1; ctx.strokeRect(r[0] + 0.5, r[1] + 0.5, r[2] - r[0] - 1, r[3] - r[1] - 1);
    ctx.fillStyle = lit ? '#000' : '#fff'; ctx.fillText(t, x, y + 1);
    ctx.globalAlpha = 1;
  }
  // artists: plain mixed case beside their ring
  function artistLabel(x, y, text, strong) {
    ctx.font = `${strong ? 700 : 400} 13px Arial, sans-serif`;
    const w = ctx.measureText(text).width;
    const r = [x - 2, y - 9, x + w + 2, y + 9];
    if (!strong && !free(r)) return; placed.push(r);
    ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    ctx.lineWidth = 4; ctx.strokeStyle = 'rgba(0,0,0,.85)'; ctx.strokeText(text, x, y);
    ctx.fillStyle = '#fff'; ctx.fillText(text, x, y);
  }
  // shows: small capitals under their square
  function showLabel(x, y, text, strong) {
    ctx.font = `700 ${strong ? 12 : 10}px "NTS Condensed", "Arial Narrow", sans-serif`;
    const t = text.toUpperCase().slice(0, 30), w = ctx.measureText(t).width;
    const r = [x - w / 2 - 3, y - 7, x + w / 2 + 3, y + 7];
    if (!strong && !free(r)) return; placed.push(r);
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    if (strong) { ctx.fillStyle = '#fff'; ctx.fillRect(r[0], r[1], r[2] - r[0], r[3] - r[1]); ctx.fillStyle = '#000'; }
    else ctx.fillStyle = 'rgba(255,255,255,.75)';
    ctx.fillText(t, x, y + 1);
  }
  function tag(x, y, text) {
    ctx.font = '700 11px "NTS Condensed", "Arial Narrow", sans-serif';
    const w = ctx.measureText(text).width;
    ctx.fillStyle = '#fff'; ctx.fillRect(x - w / 2 - 4, y - 8, w + 8, 16);
    ctx.fillStyle = '#000'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(text, x, y + 1);
    placed.push([x - w / 2 - 4, y - 8, x + w / 2 + 4, y + 8]);
  }

  // pictures: a few at a time, newest first, only once a zoom settles
  const queue = []; let loading = 0;
  function pic(slug) {
    if (pics.has(slug)) return pics.get(slug);
    if (!data.info?.[slug]?.[1]) return null;
    pics.set(slug, null); queue.push(slug); pump();
    return null;
  }
  function pump() {
    while (loading < 6 && queue.length) {
      const slug = queue.pop();
      const r = data.shows.find((x) => x[0] === slug);
      const [sx, sy] = toScreen(r[1], r[2]);
      if (sx < -60 || sx > area().w + 60 || sy < -60 || sy > area().h + 60) { pics.delete(slug); continue; }
      loading++;
      const im = new Image(); im.decoding = 'async';
      const done = () => { loading--; dirty = true; pump(); };
      im.onload = done; im.onerror = done;
      im.src = picUrl(slug);
      pics.set(slug, im);
    }
  }

  function loop(time) {
    raf = requestAnimationFrame(loop);
    if (target) {
      const k = 0.14;
      view.x += (target.x - view.x) * k; view.y += (target.y - view.y) * k; view.z *= Math.pow(target.z / view.z, k);
      if (Math.abs(target.x - view.x) < 1e-4 && Math.abs(target.y - view.y) < 1e-4 && Math.abs(target.z / view.z - 1) < 1e-3) target = null;
      dirty = true;
    }
    if (!dirty && time - t0 < (onAir.length || nowArtists.length ? 33 : 120)) return;
    t0 = time; dirty = false;
    draw(time);
  }

  // ---- the panel: where you are, and where you can go next ----
  function button(text, cls, onClick, title) { const b = el('button', cls, text); if (title) b.title = title; b.addEventListener('click', onClick); return b; }
  function artistChips(list) {
    const wrap = el('div', 'ntsmap__chips');
    list.forEach((a) => {
      const b = button(`○ ${A(a)[0]}`, 'ntsmap__chip', () => goArtist(a), `${A(a)[0]}: where they live on the map`);
      b.addEventListener('mouseenter', () => { hover = { kind: 'artist', i: a }; dirty = true; });
      b.addEventListener('mouseleave', () => { hover = null; dirty = true; });
      wrap.append(b);
    });
    return wrap;
  }
  function showRow(i, note) {
    const r = el('button', 'ntsmap__row');
    const im = el('img'); im.alt = ''; im.loading = 'lazy';
    if (data.info?.[S(i)[0]]?.[1]) im.src = picUrl(S(i)[0]); else im.style.visibility = 'hidden';
    const t = el('span', 'ntsmap__rowtext');
    t.append(el('span', 'ntsmap__rowname', showName(i)), el('span', 'ntsmap__rownote', note ?? subName(S(i)[4])));
    r.append(im, t);
    r.addEventListener('click', () => goShow(i));
    r.addEventListener('mouseenter', () => { hover = { kind: 'show', i }; dirty = true; });
    r.addEventListener('mouseleave', () => { hover = null; dirty = true; });
    return r;
  }
  function areaRow(name, note, onClick, onHover) {
    const r = button('', 'ntsmap__row ntsmap__row--area', onClick);
    r.append(el('span', 'ntsmap__rowname', name), el('span', 'ntsmap__rownote', note));
    if (onHover) { r.addEventListener('mouseenter', () => { hover = onHover; dirty = true; }); r.addEventListener('mouseleave', () => { hover = null; dirty = true; }); }
    return r;
  }
  const h = (text) => el('h3', 'ntsmap__h', text);
  // "Its range": how far its episodes stray from its usual sound, and the ones that went furthest
  function rangeBox(i) {
    const wrap = el('div');
    wrap.append(h('Its range'), el('p', 'ntsmap__meta', 'Placing its recent episodes by what they played…'));
    showRange(i).then((r) => {
      if (at.show !== i || !wrap.isConnected) return;
      range = { i, ...r };
      dirty = true;
      // frame the show with where its episodes went (the far ones are the interesting part)
      if (r.eps.length >= 4) fit([[S(i)[1], S(i)[2]], ...r.eps.map((e) => [e.x, e.y])], 0.8);
      wrap.replaceChildren(h('Its range'));
      if (r.eps.length < 4) { wrap.append(el('p', 'ntsmap__meta', 'Not enough of its recent tracklists match artists on the map to say.')); return; }
      // how wide it ranges, compared with other shows' (a show's typical stray, in map units)
      const width = r.spread / 0.03;
      const verdict = width < 0.6 ? 'Sticks close to its sound' : width < 1.2 ? 'Wanders a little' : width < 2 ? 'Ranges around' : 'Ranges widely';
      wrap.append(el('p', 'ntsmap__meta', `${verdict}: ${r.eps.length} of its recent episodes, placed by the artists they played. The dotted circle is its usual range; each ◆ an episode, the furthest out dated.`));
      const far = r.eps.slice().sort((a, b) => b.d - a.d).slice(0, 4);
      const usual = r.eps.slice().sort((a, b) => a.d - b.d)[0];
      // unfamiliar names only matter compared with how many it usually brings
      const avgNew = r.eps.reduce((a, e) => a + e.newShare, 0) / r.eps.length;
      const newer = (e) => (e.newShare > avgNew + 0.12 ? ' · more names it doesn’t usually play' : '');
      const way = (e) => (e.towards >= 0 && e.towards !== S(i)[4] ? `, towards ${subName(e.towards)}` : ', but on home ground');
      far.forEach((e, k) => wrap.append(episodeRow(i, e, `${k === 0 ? 'Furthest out' : `Further out than ${Math.max(1, Math.round(e.rank * 10))} in 10`}${way(e)}${newer(e)}`)));
      if (usual && !far.includes(usual)) wrap.append(el('p', 'ntsmap__kind ntsmap__kind--gap', 'Most like itself'), episodeRow(i, usual, `Right in the middle of its sound${newer(usual)}`));
    });
    return wrap;
  }
  function episodeRow(i, e, note) {
    const r = el('button', 'ntsmap__row ntsmap__row--ep');
    const t = el('span', 'ntsmap__rowtext');
    t.append(el('span', 'ntsmap__rowname', e.date || e.name), el('span', 'ntsmap__rownote', note));
    r.append(el('span', 'ntsmap__playmark', '◆'), t);
    const p = el('span', 'ntsmap__hear', '▶'); p.setAttribute('role', 'button'); p.tabIndex = 0; p.title = `Play ${e.name}`;
    p.addEventListener('click', (ev) => { ev.stopPropagation(); Archive.playFrom(S(i)[0], e.alias, 0); });
    r.append(p);
    r.title = `${e.name}: open the episode`;
    r.addEventListener('click', () => { close(); Archive.showEpisode(S(i)[0], e.alias); });
    r.addEventListener('mouseenter', () => { hoverEp = e; dirty = true; });
    r.addEventListener('mouseleave', () => { hoverEp = null; dirty = true; });
    return r;
  }
  // You: where your listening sits, and where you've never been
  function minePanel() {
    const out = [el('h3', 'ntsmap__h', 'You on the map')];
    if (!mine) { out.push(el('p', 'ntsmap__meta', 'Reading the tracks you’ve heard…')); return out; }
    if (!mine.total) { out.push(el('p', 'ntsmap__meta', 'Tracks you hear (30 seconds or more) collect in History › Tracks, on this computer only. Listen a while and they’ll show up here.')); return out; }
    const onMap = [...mine.zones].reduce((a, b) => a + b, 0);
    out.push(el('p', 'ntsmap__meta', `${mine.total.toLocaleString()} tracks heard, by ${mine.artists.size.toLocaleString()} artists on the map, on ${mine.shows.size} shows. Lit up: the shows and artists you’ve heard.`));
    const order = data.zones.map((z, zi) => [zi, mine.zones[zi]]).sort((a, b) => b[1] - a[1]);
    const max = Math.max(1, ...order.map(([, n]) => n));
    order.forEach(([zi, n]) => {
      const r = areaRow(zoneName(zi), n ? `${Math.round((100 * n) / Math.max(1, onMap))}% of your listening` : 'Never been', () => goZone(zi), { kind: 'zone', i: zi });
      r.style.setProperty('--mine', `${Math.round((100 * n) / max)}%`);
      r.classList.add('ntsmap__row--mine');
      if (!n) r.classList.add('is-never');
      out.push(r);
    });
    const away = button('Somewhere you haven’t been ›', 'ntsmap__btn ntsmap__btn--main', (e) => driftAway(e.currentTarget));
    away.title = 'A show still on air in a zone you’ve never heard, playing';
    out.push(el('div', 'ntsmap__actions'));
    out[out.length - 1].append(away);
    return out;
  }
  // "Now: artist – title": where the artist lives, and what's next door
  function nowBox(onShow) {
    if (nowShow < 0 && !nowArtists.length) return [];
    const wrap = el('div', 'ntsmap__now');
    wrap.append(el('p', 'ntsmap__kind', 'You’re listening'));
    if (nowTrackInfo) wrap.append(el('p', 'ntsmap__nowtrack', `${nowTrackInfo.artist} – ${nowTrackInfo.title}`));
    if (nowShow >= 0 && !onShow) wrap.append(el('p', 'ntsmap__meta', `on ${showName(nowShow)}, in ${subName(S(nowShow)[4])}`));
    const acts = el('div', 'ntsmap__actions');
    if (nowArtists.length) acts.append(button(`Where ${A(nowArtists[0])[0]} lives ›`, 'ntsmap__btn', () => goArtist(nowArtists[0])));
    if (nowShow >= 0 && !onShow) acts.append(button('The show ›', 'ntsmap__btn', () => goShow(nowShow)));
    const d = button('Drift next door', 'ntsmap__btn', (e) => drift(e.currentTarget));
    d.title = 'Somewhere next to here you haven’t been, playing';
    acts.append(d);
    wrap.append(acts);
    return [wrap];
  }
  // "41 shows on air in 2019 (up 6 on 2018)"
  function yearCount(list) {
    if (yi < 0) return `${list.length} shows`;
    const now = activeIn(list);
    if (yi === 0) return `${now} on air in ${data.years[yi]}`;
    const was = list.filter((i) => data.showYear[i][yi - 1] > 0).length, d = now - was;
    return `${now} on air in ${data.years[yi]}${d ? ` (${d > 0 ? 'up' : 'down'} ${Math.abs(d)} on ${data.years[yi - 1]})` : ''}`;
  }
  function render() {
    dirty = true;
    // the trail
    const trail = box.querySelector('.ntsmap__trail');
    const steps = [button('NTS', 'ntsmap__step', goOverview)];
    if (at.zone >= 0) steps.push(button(zoneName(at.zone), 'ntsmap__step', () => goZone(at.zone)));
    if (at.sub >= 0) steps.push(button(subName(at.sub), 'ntsmap__step', () => goSub(at.sub)));
    if (at.show >= 0) steps.push(el('span', 'ntsmap__step', `■ ${showName(at.show)}`));
    if (at.artist >= 0) steps.push(el('span', 'ntsmap__step', `○ ${A(at.artist)[0]}`));
    steps[steps.length - 1].classList.add('is-here');
    trail.replaceChildren(...steps.flatMap((x, i) => (i ? [el('span', 'ntsmap__sep', '›'), x] : [x])));
    box.querySelector('.ntsmap__up').hidden = level() === 0;

    const body = [];
    if (at.show >= 0) {
      const i = at.show, slug = S(i)[0];
      const im = el('img', 'ntsmap__pic'); im.alt = '';
      if (data.info?.[slug]?.[1]) im.src = picUrl(slug, 400); else im.hidden = true;
      body.push(el('p', 'ntsmap__kind', '■ Show'), im, el('h2', 'ntsmap__title2', showName(i)));
      if (!data.active?.includes(slug)) body.push(el('p', 'ntsmap__meta', 'Not on air lately: in the archive.'));
      if (data.showYear?.[i] && data.years.length > 1) body.push(yearBars(data.showYear[i], 'episodes'));
      const acts = el('div', 'ntsmap__actions');
      acts.append(button('▶ Play the latest', 'ntsmap__btn ntsmap__btn--main', (e) => playLatest(slug, e.currentTarget)), button('Open show', 'ntsmap__btn', () => { close(); Archive.showShow(slug); }));
      body.push(acts);
      if (i === nowShow) body.push(...nowBox(true));
      body.push(rangeBox(i));
      if (S(i)[6].length) body.push(h('Plays most'), artistChips(S(i)[6]));
      const near = data.links.filter(([a, b]) => a === i || b === i).map(([a, b]) => (a === i ? b : a)).slice(0, 6);
      if (near.length) { body.push(h('Shows nearby')); near.forEach((j) => body.push(showRow(j))); }
    } else if (at.artist >= 0) {
      const a = A(at.artist);
      body.push(el('p', 'ntsmap__kind', '○ Artist'), el('h2', 'ntsmap__title2', a[0]),
        el('p', 'ntsmap__meta', `Played on ${a[5]} shows${yi >= 0 ? ` (${aShows(at.artist)} in ${yearName()})` : ''}. Lives in ${subName(a[4])}, where they’re played most.`));
      if (data.artistYear?.[at.artist] && data.years.length > 1) body.push(yearBars(data.artistYear[at.artist], 'shows'));
      const acts = el('div', 'ntsmap__actions');
      const hearBtn = button('▶ Hear them', 'ntsmap__btn ntsmap__btn--main', () => hearArtist(at.artist, hearBtn));
      hearBtn.title = 'Play a show that played them, from that point in the mix';
      acts.append(hearBtn, button('Artist page', 'ntsmap__btn', () => { close(); Archive.showArtist(a[0]); }));
      body.push(acts);
      if (nowArtists.includes(at.artist)) body.push(...nowBox(true));
      // their most played tracks, each heard where a show played it
      const tracksBox = el('div'); body.push(tracksBox);
      Archive.artist(a[0]).then((res) => {
        const ts = res?.x?.tracks || [];
        if (!ts.length || !tracksBox.isConnected) return;
        tracksBox.append(h('Most played'));
        ts.slice(0, 5).forEach(([artist, title, n]) => {
          const r = button('', 'ntsmap__row ntsmap__row--track', async () => { r.classList.add('is-busy'); await Archive.playTrack({ artist, title }); r.classList.remove('is-busy'); });
          r.title = `Play ${title} where a show played it`;
          const text = el('span', 'ntsmap__rowtext');
          text.append(el('span', 'ntsmap__rowname', title), el('span', 'ntsmap__rownote', `${n} show${n === 1 ? '' : 's'}`));
          r.append(el('span', 'ntsmap__playmark', '▶'), text);
          tracksBox.append(r);
        });
      }).catch(() => {});
      body.push(h('Shows that play them'));
      const rows = a[6].map((i) => { const r = showRow(i); body.push(r); return [i, r]; });
      // where each show played them: a play button into that moment
      Archive.artistPlays(a[0]).then((plays) => {
        rows.forEach(([i, r]) => {
          const p = plays.get(S(i)[0])?.[0];
          if (!p || !r.isConnected) return;
          r.querySelector('.ntsmap__rownote').textContent = `Played ${p.track}${p.date ? ` · ${p.date}` : ''}`;
          const b = el('span', 'ntsmap__hear', '▶');
          b.setAttribute('role', 'button'); b.tabIndex = 0;
          b.title = `Hear ${p.track} on ${showName(i)}`;
          const go = async (e) => { e.stopPropagation(); b.textContent = '…'; await Archive.playTrackIn(S(i)[0], p.episode, { uid: p.uid, title: p.track }); b.textContent = '▶'; markNow(); };
          b.addEventListener('click', go);
          b.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(e); });
          r.append(b);
        });
      }).catch(() => {});
      const near = data.artists.map((r, j) => [j, (r[1] - a[1]) ** 2 + (r[2] - a[2]) ** 2]).filter(([j]) => j !== at.artist && !fewPlays.has(j)).sort((p, q) => p[1] - q[1]).slice(0, 8).map(([j]) => j);
      body.push(h('Artists nearby'), artistChips(near));
      if (fewPlays.has(at.artist)) body.push(el('p', 'ntsmap__meta', `Played on ${a[5]} show${a[5] === 1 ? '' : 's'} so far: placed where they were played. Too few to say who else is like them yet.`));
    } else if (at.sub >= 0) {
      const sb = data.subs[at.sub];
      body.push(el('p', 'ntsmap__kind', `Neighbourhood · ${yearCount(showsIn.sub[at.sub])}`), el('h2', 'ntsmap__title2', subName(at.sub)),
        el('p', 'ntsmap__meta', `In ${zoneName(sb[4])}.`), h(yi < 0 ? 'Artists here' : `Artists here in ${yearName()}`), artistChips(ranked(artistsIn.sub[at.sub]).slice(0, 12)), h(yi < 0 ? 'Shows here' : `On air in ${yearName()}`));
      showsIn.sub[at.sub].filter((i) => eps(i) > 0).sort((p, q) => (yi < 0 ? S(q)[5] - S(p)[5] : eps(q) - eps(p))).slice(0, 12)
        .forEach((i) => body.push(showRow(i, yi < 0 ? '' : `${eps(i)} episode${eps(i) === 1 ? '' : 's'} in ${yearName()}`)));
    } else if (at.zone >= 0) {
      const z = data.zones[at.zone];
      body.push(el('p', 'ntsmap__kind', `Zone · ${yearCount(showsIn.zone[at.zone])}`), el('h2', 'ntsmap__title2', z[4]));
      if (z[5]) body.push(el('p', 'ntsmap__meta', z[5]));
      body.push(h(yi < 0 ? 'Known for' : `Played most in ${yearName()}`), artistChips(ranked(artistsIn.zone[at.zone]).slice(0, 10)), h('Neighbourhoods'));
      data.subs.map((sb, si) => [sb, si]).filter(([sb]) => sb[4] === at.zone).sort((p, q) => activeIn(showsIn.sub[q[1]]) - activeIn(showsIn.sub[p[1]]))
        .forEach(([, si]) => body.push(areaRow(subName(si), `${yearCount(showsIn.sub[si])} · ${ranked(artistsIn.sub[si]).slice(0, 3).map((a) => A(a)[0]).join(', ')}`, () => goSub(si))));
    } else {
      const span = data.years?.length ? `${data.years[0]}–${data.years[data.years.length - 1]}` : '';
      body.push(el('h2', 'ntsmap__title2', yi < 0 ? 'The NTS map' : `NTS in ${yearName()}`),
        el('p', 'ntsmap__meta', yi < 0
          ? `${data.shows.length} shows from ${span} in ${data.zones.length} zones, grouped by what they play. ■ is a show, ○ an artist. Step into a zone, or find an artist you like.`
          : `${activeIn(data.shows.map((_, i) => i))} of the ${data.shows.length} shows were on air. The zones stay put; what lights up is who was playing that year.`));
      body.push(...nowBox());
      if (mineOn) { body.push(...minePanel()); panel.replaceChildren(...body); panel.scrollTop = 0; return; }
      body.push(h('Zones'));
      data.zones.map((z, zi) => [z, zi]).sort((p, q) => activeIn(showsIn.zone[q[1]]) - activeIn(showsIn.zone[p[1]]))
        .forEach(([z, zi]) => body.push(areaRow(z[4], yi < 0 ? (z[5] || artistsIn.zone[zi].slice(0, 3).map((a) => A(a)[0]).join(', ')) : `${yearCount(showsIn.zone[zi])} · ${ranked(artistsIn.zone[zi]).slice(0, 3).map((a) => A(a)[0]).join(', ')}`, () => goZone(zi), { kind: 'zone', i: zi })));
    }
    panel.replaceChildren(...body);
    panel.scrollTop = 0;
  }

  // a small bar per year: when a show was on, or an artist was played; click a bar to go to that year
  function yearBars(vals, what) {
    const max = Math.max(1, ...vals);
    const wrap = el('div', 'ntsmap__bars');
    data.years.forEach((y, k) => {
      const b = el('button', 'ntsmap__bar' + (k === yi ? ' is-on' : ''));
      b.style.setProperty('--h', `${Math.round((vals[k] / max) * 100)}%`);
      b.title = `${y}: ${vals[k]} ${what}`;
      b.append(el('span', 'ntsmap__barfill'), el('span', 'ntsmap__barlabel', `’${String(y).slice(2)}`));
      b.addEventListener('click', () => setYear(k));
      wrap.append(b);
    });
    return wrap;
  }
  // the time slider: all years, or one
  function setYear(k) {
    yi = k;
    box.querySelectorAll('.ntsmap__year').forEach((b) => b.classList.toggle('is-on', +b.dataset.k === k));
    render();
  }
  function play() {
    const btn = box.querySelector('.ntsmap__playyears');
    if (playTimer) { clearInterval(playTimer); playTimer = 0; btn.textContent = '▶ Play the years'; return; }
    btn.textContent = '■ Stop';
    setYear(0);
    playTimer = setInterval(() => {
      if (!box) { clearInterval(playTimer); playTimer = 0; return; }
      if (yi >= data.years.length - 1) { clearInterval(playTimer); playTimer = 0; btn.textContent = '▶ Play the years'; return; }
      setYear(yi + 1);
    }, 1800);
  }
  function timeBar() {
    const bar = box.querySelector('.ntsmap__time');
    if (!data.years || data.years.length < 2) { bar.hidden = true; return; }
    const all = button('All years', 'ntsmap__year is-on', () => setYear(-1)); all.dataset.k = -1;
    const ys = data.years.map((y, k) => { const b = button(String(y), 'ntsmap__year', () => setYear(k)); b.dataset.k = k; return b; });
    bar.replaceChildren(all, ...ys, button('▶ Play the years', 'ntsmap__btn ntsmap__playyears', play));
  }

  // ---- A show's range: its recent episodes placed by what they played, against its usual sound ----
  // Each episode sits at the middle of the artists it played (those with a place on the map); the
  // show's usual sound is the middle of its episodes, its range how far they usually stray.
  const ranges = new Map();          // slug -> Promise<{ eps, centre, spread }>
  let artistByName = null;
  function showRange(i) {
    const slug = S(i)[0];
    if (ranges.has(slug)) return ranges.get(slug);
    artistByName ||= new Map(data.artists.map((r, k) => [Chart.norm(r[0]), k]));
    const p = (async () => {
      const list = (await window.nts.api(`/api/v2/shows/${slug}/episodes?limit=24`).catch(() => null))?.results || [];
      const eps = [];
      let next = 0;
      await Promise.all([0, 1, 2, 3].map(async () => {
        while (next < list.length) {
          const e = list[next++];
          const tl = (await window.nts.api(`/api/v2/shows/${slug}/episodes/${e.episode_alias}/tracklist`).catch(() => null))?.results || [];
          const names = new Set(), hits = [];
          for (const t of tl) for (const a of String(t.artist || '').split(/\s*(?:,|&|\bx\b|\bfeat\.?|\bft\.?)\s*/i)) {
            const k = Chart.norm(a);
            if (!k) continue;
            names.add(k);
            const ai = artistByName.get(k);
            if (ai != null) hits.push(ai);
          }
          if (hits.length < 3) continue;                              // too little to place it
          const x = hits.reduce((a, k) => a + A(k)[1], 0) / hits.length, y = hits.reduce((a, k) => a + A(k)[2], 0) / hits.length;
          eps.push({ alias: e.episode_alias, name: e.name, date: e.broadcast ? fmtDay(e.broadcast) : '', x, y, names, placed: hits.length, tracks: tl.length });
        }
      }));
      if (eps.length < 4) return { eps, centre: [S(i)[1], S(i)[2]], spread: 0 };
      const med = (v) => { const a = v.slice().sort((p, q) => p - q); return a[Math.floor(a.length / 2)]; };
      const centre = [med(eps.map((e) => e.x)), med(eps.map((e) => e.y))];
      eps.forEach((e) => { e.d = Math.hypot(e.x - centre[0], e.y - centre[1]); });
      const spread = med(eps.map((e) => e.d)) || 0.001;
      const sorted = eps.map((e) => e.d).sort((a, b) => a - b);
      eps.forEach((e) => {
        e.rank = sorted.filter((d) => d < e.d).length / Math.max(1, eps.length - 1);     // 0 most usual .. 1 furthest out
        // artists this show doesn't play in its other episodes
        const others = new Set(); eps.forEach((o) => { if (o !== e) o.names.forEach((n) => others.add(n)); });
        e.newShare = e.names.size ? [...e.names].filter((n) => !others.has(n)).length / e.names.size : 0;
        // which way it went: the neighbourhood of the nearest show to where it landed
        let best = -1, bd = Infinity;
        data.shows.forEach((r, k) => { const d2 = (r[1] - e.x) ** 2 + (r[2] - e.y) ** 2; if (d2 < bd) { bd = d2; best = k; } });
        e.towards = best >= 0 ? S(best)[4] : -1;
      });
      return { eps, centre, spread };
    })().catch(() => ({ eps: [], spread: 0 }));
    ranges.set(slug, p);
    return p;
  }
  const fmtDay = (iso) => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  let range = null;                  // the selected show's, once worked out: { i, eps, centre, spread }
  let hoverEp = null;

  // ▶ Hear them: a show that played this artist, from that moment (the most recent such play)
  async function hearArtist(ai, btn) {
    const label = btn?.textContent;
    if (btn) btn.textContent = 'Finding them…';
    const plays = await Archive.artistPlays(A(ai)[0]).catch(() => new Map());
    // the shows that play them most first, newest play first; older episodes without audio are passed over
    const mine = A(ai)[6].map((i) => S(i)[0]);
    const order = [...mine.filter((sl) => plays.has(sl)), ...[...plays.keys()].filter((sl) => !mine.includes(sl))]
      .flatMap((sl) => plays.get(sl).slice(0, 2).map((p) => [sl, p]));
    let played = null;
    for (const [sl, p] of order.slice(0, 8)) {
      if (await Archive.playTrackIn(sl, p.episode, { uid: p.uid, title: p.track, quiet: true })) { played = [sl, p]; break; }
    }
    if (played) {
      const i = nowIndex?.get(played[0]);
      status(`Playing ${played[1].track} on ${data.info?.[played[0]]?.[0] || played[0]}`);
      if (i != null) { nowShow = i; dirty = true; }
    } else status(order.length ? `The episodes with ${A(ai)[0]} in them aren’t back online on NTS yet` : `Couldn’t find an episode with ${A(ai)[0]} in it`);
    if (btn?.isConnected) btn.textContent = label;
  }
  const status = (text) => { const st = box?.querySelector('.ntsmap__found'); if (st) st.textContent = text; };

  // Drift: next door. A neighbouring neighbourhood you haven't been to (through the shows that link
  // them), a show there that's still on air, and its latest episode playing
  async function drift(btn) {
    const from = at.show >= 0 ? at.show : nowShow >= 0 ? nowShow : at.sub >= 0 ? showsIn.sub[at.sub][0] : at.zone >= 0 ? showsIn.zone[at.zone][0] : Math.floor(Math.random() * data.shows.length);
    const here = S(from)[4];
    visited.add(here);
    const ways = new Map();                                    // neighbourhood -> links to it from here
    showsIn.sub[here].forEach((i) => data.links.forEach(([a, b]) => {
      const o = a === i ? b : b === i ? a : -1;
      if (o >= 0 && S(o)[4] !== here) ways.set(S(o)[4], (ways.get(S(o)[4]) || 0) + 1);
    }));
    // next door means the same zone first; across the border once that's explored
    const zone = S(from)[3], same = (sb) => (data.subs[sb][4] === zone ? 1 : 0);
    let options = [...ways].filter(([sb]) => !visited.has(sb)).sort((p, q) => same(q[0]) - same(p[0]) || q[1] - p[1]);
    if (options.some(([sb]) => same(sb))) options = options.filter(([sb]) => same(sb));
    else {
      // no link into the rest of this zone: the nearest unexplored neighbourhoods in it, on the map
      const c = data.subs[here];
      const near = data.subs.map((sb, k) => [k, (sb[0] - c[0]) ** 2 + (sb[1] - c[1]) ** 2]).filter(([k]) => k !== here && same(k) && !visited.has(k)).sort((p, q) => p[1] - q[1]);
      if (near.length) options = near.slice(0, 2);
    }
    options = options.slice(0, 3).map(([sb]) => sb);
    if (!options.length) options = [...ways.keys()];
    if (!options.length) options = data.subs.map((_, k) => k).filter((k) => k !== here);
    const sb = options[Math.floor(Math.random() * options.length)];
    visited.add(sb);
    const live = showsIn.sub[sb].filter((i) => data.active?.includes(S(i)[0]));
    const pool = live.length ? live : showsIn.sub[sb];
    const i = pool[Math.floor(Math.random() * pool.length)];
    goShow(i);
    status(`Drifted next door: ${subName(sb)}${S(i)[3] !== S(from)[3] ? `, in ${zoneName(S(i)[3])}` : ''}`);
    await playLatest(S(i)[0], btn);
  }

  // What's playing: its show, and the artist of the track you're hearing (marked on the map)
  function markNow() {
    if (!box || !data || !nowIndex) return;
    const cur = typeof source !== 'undefined' && source === 'archive' ? TrackNotify.currentTrack()?.track
      : (typeof LiveNow !== 'undefined' && typeof playing !== 'undefined' && playing ? LiveNow.track : null);
    const show = listeningTo(nowIndex);
    const sig = `${show}|${cur?.artist}|${cur?.title}`;
    if (sig === nowSig) return;
    nowSig = sig;
    nowShow = show;
    const want = new Set(String(cur?.artist || '').split(/\s*(?:,|&|\bx\b|\bfeat\.?|\bft\.?|\band\b)\s*/i).map((x) => Chart.norm(x)).filter(Boolean));
    want.add(Chart.norm(cur?.artist || ''));
    nowArtists = cur ? data.artists.map((r, k) => (want.has(Chart.norm(r[0])) ? k : -1)).filter((k) => k >= 0) : [];
    if (cur && !nowArtists.length) {                       // not on the map: place them, then mark them
      const first = String(cur.artist || '').split(/\s*(?:,|&|\bx\b|\bfeat\.?|\bft\.?)\s*/i)[0];
      placeArtist(first).then((ai) => { if (ai >= 0 && nowSig === sig) { nowArtists = [ai]; dirty = true; if (level() === 0 || at.show === nowShow) render(); } });
    }
    nowTrackInfo = cur ? { artist: cur.artist, title: cur.title } : null;
    dirty = true;
    if (level() === 0 || at.show === nowShow || nowArtists.includes(at.artist)) render();
  }
  let nowTrackInfo = null, nowTimer = 0;

  async function playLatest(slug, btn) {
    const label = btn?.textContent;
    if (btn) btn.textContent = 'Loading…';
    try {
      const res = await window.nts.api(`/api/v2/shows/${slug}/episodes?limit=1`);
      const ep = res.results?.[0];
      if (ep) { await Archive.playFrom(slug, ep.episode_alias, 0); nowShow = data.shows.findIndex((r) => r[0] === slug); dirty = true; setTimeout(markNow, 1500); }
    } catch {}
    if (btn?.isConnected) btn.textContent = label;
  }

  // An artist without a place of their own (the map keeps the best known few thousand): put them at
  // the middle of the shows that play them most, in the neighbourhood most of those shows are in
  const placed2 = new Map();
  const fewPlays = new Set();          // placed from track search: too few shows to say who's like them
  async function placeArtist(name) {
    const k = Chart.norm(name);
    const have = data.artists.findIndex((r) => Chart.norm(r[0]) === k);
    if (have >= 0) return have;
    if (placed2.has(k)) return placed2.get(k);
    const res = await Archive.artist(name).catch(() => null);
    const index = nowIndex || new Map(data.shows.map((r, i) => [r[0], i]));
    let where = (res?.x?.top || []).map(([s, c]) => [index.get(s), c]).filter(([i]) => i != null);
    let label = res?.x?.name, count = res?.x?.shows, few = false;
    if (!where.length) {
      // played on fewer than 3 shows (no artist file): where NTS's track search says they were played
      const plays = await Archive.artistPlays(name).catch(() => new Map());
      where = [...plays].map(([s, l]) => [index.get(s), l.length]).filter(([i]) => i != null);
      label = name; count = plays.size; few = true;
    }
    if (!data || !where.length) return -1;
    const tot = where.reduce((a, [, c]) => a + c, 0);
    const x = where.reduce((a, [i, c]) => a + S(i)[1] * c, 0) / tot, y = where.reduce((a, [i, c]) => a + S(i)[2] * c, 0) / tot;
    const votes = new Map(); where.forEach(([i, c]) => votes.set(S(i)[4], (votes.get(S(i)[4]) || 0) + c));
    const sub = [...votes].sort((a, b) => b[1] - a[1])[0][0];
    const ai = data.artists.push([label, x + 0.004, y - 0.004, data.subs[sub][4], sub, count, where.sort((p, q) => q[1] - p[1]).map(([i]) => i).slice(0, 8)]) - 1;
    if (few) fewPlays.add(ai);
    artistsIn.zone[data.subs[sub][4]].push(ai); artistsIn.sub[sub].push(ai);
    placed2.set(k, ai);
    return ai;
  }

  // find: an artist on the map, a show by name, or an artist via the shows that play them
  async function find(q) {
    const want = Chart.norm(q);
    const status = box.querySelector('.ntsmap__found');
    status.textContent = '';
    if (!want) return;
    const ai = data.artists.findIndex((r) => Chart.norm(r[0]) === want);
    if (ai >= 0) { goArtist(ai); return; }
    const si = data.shows.findIndex((r, i) => Chart.norm(showName(i)) === want);
    if (si >= 0) { goShow(si); return; }
    const placed = await placeArtist(q);
    if (!box) return;
    if (placed >= 0) { goArtist(placed); return; }
    const loose = data.artists.findIndex((r) => Chart.norm(r[0]).startsWith(want));
    if (loose >= 0) { goArtist(loose); return; }
    const looseShow = data.shows.findIndex((r, i) => Chart.norm(showName(i)).includes(want));
    if (looseShow >= 0) { goShow(looseShow); return; }
    status.textContent = `Couldn’t find ${q} on the map.`;
  }

  // ---- input ----
  function hit(mx, my) {
    let best = null, bd = 14 * 14;
    const L = level();
    data.artists.forEach(([, x, y, zone, sub], i) => {
      if (!(L >= 1 || view.z > 2.2) && i !== at.artist) return;
      if (L >= 1 && !inFocus(zone, sub)) return;
      const [sx, sy] = toScreen(x, y); const d = (sx - mx) ** 2 + (sy - my) ** 2;
      if (d < bd) { bd = d; best = { kind: 'artist', i }; }
    });
    data.shows.forEach(([, x, y], i) => { const [sx, sy] = toScreen(x, y); const d = (sx - mx) ** 2 + (sy - my) ** 2; if (d < bd) { bd = d; best = { kind: 'show', i }; } });
    if (best) return best;
    let zi = -1, zd = 60 * 60;      // otherwise: the zone you're over
    data.shows.forEach(([, x, y, zone]) => { const [sx, sy] = toScreen(x, y); const d = (sx - mx) ** 2 + (sy - my) ** 2; if (d < zd) { zd = d; zi = zone; } });
    return zi >= 0 ? { kind: 'zone', i: zi } : null;
  }
  function bind() {
    let drag = null, moved = false, last = { x: 0, y: 0 };
    cv.addEventListener('pointerdown', (e) => { drag = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y }; moved = false; cv.setPointerCapture(e.pointerId); });
    cv.addEventListener('pointermove', (e) => {
      last = { x: e.clientX, y: e.clientY };
      const r = cv.getBoundingClientRect();
      if (drag) {
        const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
        if (Math.abs(dx) + Math.abs(dy) > 3) moved = true;
        if (moved) { view.x = drag.vx - dx / scale(); view.y = drag.vy - dy / scale(); target = null; dirty = true; }
        return;
      }
      const hh = hit(e.clientX - r.left, e.clientY - r.top);
      if (JSON.stringify(hh) !== JSON.stringify(hover)) { hover = hh; dirty = true; }
      cv.style.cursor = hh ? 'pointer' : 'grab';
    });
    cv.addEventListener('pointerup', () => {
      drag = null;
      if (moved || !hover) return;
      if (hover.kind === 'show') goShow(hover.i);
      else if (hover.kind === 'artist') goArtist(hover.i);
      else if (hover.kind === 'zone') {
        if (at.zone !== hover.i) { goZone(hover.i); return; }
        // inside a zone: a click goes to the neighbourhood under the cursor
        const r = cv.getBoundingClientRect();
        const [mx, my] = toMap(last.x - r.left, last.y - r.top);
        let best = -1, bd = Infinity;
        showsIn.zone[at.zone].forEach((i) => { const d = (S(i)[1] - mx) ** 2 + (S(i)[2] - my) ** 2; if (d < bd) { bd = d; best = i; } });
        if (best >= 0 && S(best)[4] !== at.sub) goSub(S(best)[4]);
      }
    });
    cv.addEventListener('pointerleave', () => { hover = null; dirty = true; });
    cv.addEventListener('wheel', (e) => {
      e.preventDefault();
      const r = cv.getBoundingClientRect();
      const [mx, my] = toMap(e.clientX - r.left, e.clientY - r.top);
      const z = Math.max(0.8, Math.min(16, view.z * Math.exp(-e.deltaY * 0.0015)));
      view.x = mx - (mx - view.x) * (view.z / z); view.y = my - (my - view.y) * (view.z / z); view.z = z;
      target = null; dirty = true;
    }, { passive: false });
    new ResizeObserver(() => { if (!cv) return; cv.width = Math.round(cv.clientWidth * dpr()); cv.height = Math.round(cv.clientHeight * dpr()); dirty = true; }).observe(cv);
  }
  const onKey = (e) => {
    if (!box) return;
    if (e.key === 'Tab') { window.trapTab?.(box, e); e.stopPropagation(); return; }
    if (e.target.tagName === 'INPUT') { if (e.key === 'Escape') { e.target.blur(); e.preventDefault(); e.stopPropagation(); } return; }
    const step = 0.08 / view.z;
    if (e.key === 'Escape' || e.key === 'Backspace') up();
    else if (e.key === '+' || e.key === '=') fly(view.x, view.y, view.z * 1.6);
    else if (e.key === '-') fly(view.x, view.y, view.z / 1.6);
    else if (e.key === 'ArrowLeft') fly(view.x - step, view.y, view.z);
    else if (e.key === 'ArrowRight') fly(view.x + step, view.y, view.z);
    else if (e.key === 'ArrowUp') fly(view.x, view.y - step, view.z);
    else if (e.key === 'ArrowDown') fly(view.x, view.y + step, view.z);
    else return;
    e.preventDefault(); e.stopPropagation();
  };

  // what's playing now, if it's on the map (renderer.js: source, playing, live, channel)
  function listeningTo(index) {
    const ep = ArchivePlayer.state.episode;
    if (typeof source !== 'undefined' && source === 'archive' && ep?.show && index.has(ep.show)) return index.get(ep.show);
    if (typeof playing !== 'undefined' && playing && typeof live !== 'undefined') {
      const s = showInfo(live?.results?.[channel]).show;
      if (index.has(s)) return index.get(s);
    }
    return -1;
  }

  async function open(start = {}) {
    if (box) close();
    opener = document.activeElement;
    box = el('div', 'ntsmap');
    box.tabIndex = -1;
    box.setAttribute('role', 'dialog'); box.setAttribute('aria-label', 'The NTS map');
    box.innerHTML = `<div class="ntsmap__top">
        <nav class="ntsmap__trail" aria-label="Where you are"></nav>
        <form class="ntsmap__find"><input type="search" placeholder="Find an artist or show" aria-label="Find an artist or show" spellcheck="false"></form>
        <button class="ntsmap__btn ntsmap__you" aria-pressed="false" title="Your listening on the map: the shows and artists you’ve heard (kept on this computer)">You</button>
        <button class="ntsmap__btn ntsmap__drift" title="Next door: a neighbourhood next to here you haven’t been to, playing">Drift</button>
        <button class="ntsmap__btn ntsmap__up" title="Out one level (Esc)">↑ Out</button>
        <button class="ntsmap__close" aria-label="Close">×</button>
      </div>
      <div class="ntsmap__main"><canvas class="ntsmap__canvas"></canvas><aside class="ntsmap__panel"></aside>
        <p class="ntsmap__found" aria-live="polite"></p>
        <div class="ntsmap__time" role="group" aria-label="Year"></div>
        <p class="ntsmap__key">■ show &nbsp; ○ artist &nbsp;·&nbsp; click to go in, Esc to go out, scroll to zoom</p></div>`;
    document.body.append(box);
    box.focus();
    document.addEventListener('keydown', onKey, true);
    cv = box.querySelector('canvas'); ctx = cv.getContext('2d'); panel = box.querySelector('.ntsmap__panel');
    box.querySelector('.ntsmap__close').addEventListener('click', close);
    box.querySelector('.ntsmap__up').addEventListener('click', up);
    box.querySelector('.ntsmap__drift').addEventListener('click', (e) => data && drift(e.currentTarget));
    box.querySelector('.ntsmap__you').addEventListener('click', () => data && setMine(!mineOn));
    box.querySelector('.ntsmap__find').addEventListener('submit', (e) => { e.preventDefault(); find(e.target.querySelector('input').value); });
    panel.append(el('p', 'ntsmap__meta', 'Loading the map…'));
    data = await window.nts.chart('map').catch(() => null);
    if (!box) return;
    if (!data?.shows?.length || !data.artists) { panel.replaceChildren(el('p', 'ntsmap__meta', 'The map isn’t ready yet. It’s worked out once a day.')); return; }
    showsIn = { zone: data.zones.map(() => []), sub: data.subs.map(() => []) };
    data.shows.forEach((r, i) => { showsIn.zone[r[3]].push(i); showsIn.sub[r[4]].push(i); });
    artistsIn = { zone: data.zones.map(() => []), sub: data.subs.map(() => []) };       // most played first
    data.artists.forEach((r, i) => { artistsIn.zone[r[3]].push(i); artistsIn.sub[r[4]].push(i); });
    const index = new Map(data.shows.map((r, i) => [r[0], i]));
    onAir = ((typeof live !== 'undefined' && live?.results) || []).slice(0, 2).map((r, k) => ({ i: index.get(showInfo(r).show), ch: k + 1 })).filter((x) => x.i != null);
    follows = new Set((typeof Following !== 'undefined' ? Following.all() : []).map((s) => index.get(s)).filter((i) => i != null));
    nowIndex = index;
    nowSig = '';
    mine = null; mineOn = false;
    offHeard = Heard.onAdd(() => { if (mine) loadMine().then(() => { if (mineOn) render(); }); });   // new tracks heard while it's open
    markNow();
    nowTimer = setInterval(markNow, 2000);               // follows the track changes while open
    yi = -1;
    timeBar();
    bind();
    cv.width = Math.round(cv.clientWidth * dpr()); cv.height = Math.round(cv.clientHeight * dpr());
    view = { x: 0.5, y: 0.5, z: 1 };
    // start somewhere: what you asked for, else what you're listening to, else the whole map
    const ai = start.artist ? data.artists.findIndex((r) => Chart.norm(r[0]) === Chart.norm(start.artist)) : -1;
    const si = start.show ? (index.get(start.show) ?? -1) : -1;
    if (ai >= 0) goArtist(ai);
    else if (si >= 0) goShow(si);
    else if (start.artist) { goOverview(); find(start.artist); }
    else if (start.now && nowArtists.length) goArtist(nowArtists[0]);
    else if (start.mine) { goOverview(); setMine(true); }
    else if (lastPlace && lastPlace.n === data.shows.length) {     // back where you were (this session)
      at = { ...lastPlace.at };
      if (at.artist >= data.artists.length) at.artist = -1;
      view = { ...lastPlace.view };
      render();
    }
    else if (nowShow >= 0) goShow(nowShow);
    else goOverview();
    raf = requestAnimationFrame(loop);
  }
  let lastPlace = null;
  let offHeard = null;               // where you were when you closed it: reopening goes back there
  function close() {
    if (!box) return;
    if (data?.shows) lastPlace = { at: { ...at }, view: { ...(target || view) }, n: data.shows.length };
    cancelAnimationFrame(raf);
    clearInterval(playTimer); playTimer = 0;
    clearInterval(nowTimer); nowTimer = 0;
    offHeard?.(); offHeard = null;
    document.removeEventListener('keydown', onKey, true);
    box.remove(); box = null; cv = ctx = panel = null; hover = null; target = null;
    if (opener?.isConnected) opener.focus();
    opener = null;
  }
  return { open, close };
})();
