'use strict';

const HOLD_MS = 300;
const INSPECT_S = 15;
const BOUNCE_MS = 250;
const PARITY_ALG = "R U R' F' R U2 R' U2 R' F R U R U2 R' U'";
const EDGE_ALG = "R U R' U' R' F R2 U' R' U' R U R' F'";
const CORNER_ALG = "R U' R' U' R U R' F' R U R' U' R' F R";
const $ = (id) => document.getElementById(id);
const timerEl = $('timer');

const TRAIN = new Set(['wcross', 'oll2', 'pll2', 'oll', 'pll']);
let trainSet = TRAIN.has(localStorage.getItem('train-set')) ? localStorage.getItem('train-set') : 'pll';
// Other cube sizes: mode id -> cube size. They share the 3×3 timer, inspection and stats.
const SIZES = { 222: 2, 444: 4, 555: 5, 666: 6, 777: 7 };
// 3×3 parts (cross, F2L, OLL) are timed like 3×3 on a normal 3×3 scramble but get their own solves and leaderboard
const PARTS = { cross: 'White cross', f2l: 'F2L', ollstep: 'OLL' };
const PART_HASH = { '#cross': 'cross', '#f2l': 'f2l', '#oll-step': 'ollstep' };
const PART_TAB_HASH = { cross: '#cross', f2l: '#f2l', ollstep: '#oll-step' };
const SIZE_HASH = { '#2x2': '222', '#4x4': '444', '#5x5': '555', '#6x6': '666', '#7x7': '777' };
const SIZE_TAB_HASH = { 222: '#2x2', 444: '#4x4', 555: '#5x5', 666: '#6x6', 777: '#7x7' };
let mode = { '#bld': 'bld', '#train': trainSet, ...SIZE_HASH, ...PART_HASH }[location.hash] || '333';
const isTrain = () => TRAIN.has(mode);
const MODE_LABEL = { 222: '2×2', 333: '3×3', 444: '4×4', 555: '5×5', 666: '6×6', 777: '7×7', bld: 'blindfolded', cross: 'white cross', f2l: 'F2L', ollstep: 'OLL', wcross: 'white cross trainer', pll: 'PLL trainer', oll: 'OLL trainer', pll2: '2-look PLL trainer', oll2: '2-look OLL trainer' };
let solves = [];
let scramble = '';
let state = 'idle'; // idle | holding | ready | inspecting | running | stopped
let inspectStart = 0;
let inspectTimer = null;
let holdTimer = null;
let startTime = 0;
let raf = 0;
let inspectPenalty = null;
let lastStop = 0;
let memoAt = null; // BLD memo split (ms since start)
let splitAt = 0;
let isPb = false;
let trainCase = null; // trainer case being drilled
let challenge = null; // { kind, code, scramble } during a daily/race solve

// ---------- formatting ----------
function fmt(ms) {
  const cs = Math.floor(ms / 10);
  const s = Math.floor(cs / 100);
  const c = String(cs % 100).padStart(2, '0');
  if (s >= 60) return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}.${c}`;
  return `${s}.${c}`;
}
// Effective time: null means DNF
const eff = (s) => (s.penalty === 'DNF' ? null : s.time_ms + (s.penalty === '+2' ? 2000 : 0));
const fmtSolve = (s) => (s.penalty === 'DNF' ? 'DNF' : fmt(eff(s)) + (s.penalty === '+2' ? '+' : ''));
const esc = (t) => String(t).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const faceOf = (m) => (m.match(/[A-Za-z]/) || [''])[0];
const chips = (alg) => alg.split(' ').map((m) =>
  `<span data-f="${esc(faceOf(m))}" tabindex="0" title="Show the cube after this move">${esc(m)}</span>`).join('');

// ---------- scramble ----------
function genScramble() {
  const faces = ['U', 'D', 'L', 'R', 'F', 'B'];
  const axis = { U: 0, D: 0, L: 1, R: 1, F: 2, B: 2 };
  const mods = ['', "'", '2'];
  const moves = [];
  let last = -1, prev = -1; // last face, face before it
  while (moves.length < 20) {
    const f = faces[Math.floor(Math.random() * 6)];
    if (f === last) continue;
    // Skip e.g. "U D U": same axis as last two moves
    if (last !== -1 && prev !== -1 && axis[f] === axis[last] && axis[f] === axis[prev]) continue;
    moves.push(f + mods[Math.floor(Math.random() * 3)]);
    prev = last === -1 ? -1 : axis[last] === axis[f] ? last : -1;
    last = f;
  }
  return moves.join(' ');
}
// 2×2: short random-move scramble. 4×4+: random outer and wide-layer turns (WCA-style notation: Rw, 3Rw), never
// repeating a face within a run of turns on the same axis.
// 2×2 states within 3 moves of solved (U/R/F turns, half turns count as one), keyed by corner stickers only.
let nearSolved2 = null;
const key2 = (st) => [...Array(6).keys()].flatMap((f) => [0, 2, 6, 8].map((i) => st[f * 9 + i])).join();
function isTooEasy2(alg) {
  if (!nearSolved2) {
    nearSolved2 = new Set([key2(Cube.solved())]);
    let frontier = [Cube.solved()];
    for (let d = 0; d < 3; d++) {
      const next = [];
      for (const st of frontier) for (const m of ['U', "U'", 'U2', 'R', "R'", 'R2', 'F', "F'", 'F2']) {
        const t = Cube.apply(st, m), k = key2(t);
        if (!nearSolved2.has(k)) { nearSolved2.add(k); next.push(t); }
      }
      frontier = next;
    }
  }
  return nearSolved2.has(key2(Cube.apply(Cube.solved(), alg)));
}
function genSizeScramble(n) {
  if (n === 2) { // the scramble must need at least 4 moves to solve
    let s;
    do s = genSizeScramble0(2); while (isTooEasy2(s));
    return s;
  }
  return genSizeScramble0(n);
}
function genSizeScramble0(n) {
  const faces = ['U', 'D', 'L', 'R', 'F', 'B'], axis = { U: 0, D: 0, L: 1, R: 1, F: 2, B: 2 }, mods = ['', "'", '2'];
  const pick = (a) => a[Math.floor(Math.random() * a.length)];
  const use = n === 2 ? ['U', 'R', 'F'] : faces;
  const layers = n === 2 ? [''] : n <= 5 ? ['', 'w'] : ['', 'w', '3'];
  const len = n === 2 ? 10 : { 4: 40, 5: 60, 6: 80, 7: 100 }[n];
  const moves = [];
  let run = new Set(), ax = -1;
  while (moves.length < len) {
    const f = pick(use);
    if (axis[f] === ax && run.has(f)) continue;
    if (axis[f] !== ax) { run = new Set(); ax = axis[f]; }
    run.add(f);
    const l = pick(layers);
    moves.push((l === '3' ? '3' + f + 'w' : f + l) + pick(mods));
  }
  return moves.join(' ');
}
function newScramble() {
  if (learning()) return; // learn mode sets up its own cases
  closeViewer();
  let label = '';
  if (challenge && mode === '333') scramble = challenge.scramble;
  else if (mode === 'wcross') {
    scramble = genCrossScramble();
    trainCase = String(Cube.crossLength(scramble));
    hideCrossSolution();
  } else if (isTrain()) {
    const [id, , alg] = pickCase();
    const pre = Math.floor(Math.random() * 4), post = Math.floor(Math.random() * 4), dis = disguisedCase(mode, alg);
    trainCase = id;
    scramble = dis ? dis.setup : Cube.setup(alg, pre, post);
    label = `<em class="scr-label">${dis ? 'Disguised setup' : 'Setup'}</em>`;
    const sol = $('train-sol');
    sol.dataset.start = scramble;
    sol.innerHTML = '<em class="scr-label">Solve</em>' + (dis ? chips(dis.oll) + finishChips(dis, 'scr-label') : chips(Cube.solution(alg, pre, post)));
  } else scramble = SIZES[mode] ? genSizeScramble(SIZES[mode]) : genScramble();
  $('scramble').innerHTML = label + chips(scramble);
  hideMemoResult();
}

// ---------- move viewer: click a move chip to see the cube after it ----------
const viewer = document.createElement('div');
viewer.className = 'mv';
viewer.hidden = true;
let mvSrc = null, mvMoves = [], mvStart = null, mvPos = 0;
const FACE_NAME = { U: 'top', D: 'bottom', L: 'left', R: 'right', F: 'front', B: 'back' };
function describeMove(m) {
  const amt = /2'?$/.test(m) ? 'half turn' : m.endsWith("'") ? 'counter-clockwise' : 'clockwise', f = m[0];
  if ('xyz'.includes(f)) return `turn the whole cube (${f} axis), ${amt}`;
  if ('MES'.includes(f)) return `${{ M: 'middle', E: 'equator', S: 'standing' }[f]} slice, ${amt}`;
  const wide = f !== f.toUpperCase() || m.includes('w');
  return `${FACE_NAME[f.toUpperCase()]} ${wide ? 'two layers' : 'face'}, ${amt}`;
}
const chipsOf = (src) => [...src.querySelectorAll(':scope > span')];
function markChips(src, pos) {
  chipsOf(src).forEach((c, i) => { c.classList.toggle('mv-on', i === pos - 1); c.classList.toggle('mv-done', i < pos - 1); });
}
function renderViewer() {
  const p = mvPos, mv = mvMoves[p - 1];
  let st;
  try { st = Cube.apply(mvStart, mvMoves.slice(0, p).join(' ')); } catch { closeViewer(); return; }
  const yellowTop = learning(); // learn mode holds the cube the way the last layer is solved
  const startText = mvSrc.dataset.start ? 'The case, before the first move'
    : mode === 'wcross' ? 'Solve your whole cube and hold it like this: white on top, green in front. Then press Next and copy each move.'
    : `Solved cube: ${yellowTop ? 'yellow' : 'white'} on top, green in front`;
  viewer.innerHTML = `<div class="mv-cubes">${Cube.cubeSvg(st, { size: 170, move: mv, yellowTop })}
      <figure class="mv-back">${Cube.cubeSvg(st, { size: 86, back: true, yellowTop })}<figcaption>Back</figcaption></figure></div>
    <div class="mv-side">
      <span class="mv-step">${p ? `Move ${p} of ${mvMoves.length}` : 'Start'}</span>
      <div class="mv-move">${p ? `<b>${esc(mv)}</b><span>${describeMove(mv)}</span>` : `<span>${startText}</span>`}</div>
      <div class="mv-btns">
        <button type="button" data-mv="first" class="icon" aria-label="Back to start"${p ? '' : ' disabled'}>${UI.icon('first')}</button>
        <button type="button" data-mv="prev"${p ? '' : ' disabled'}>Previous</button>
        <button type="button" data-mv="next"${p < mvMoves.length ? '' : ' disabled'}>Next</button>
        <button type="button" data-mv="last" class="icon" aria-label="Jump to end"${p < mvMoves.length ? '' : ' disabled'}>${UI.icon('last')}</button>
        <button type="button" data-mv="close" class="icon mv-x" aria-label="Close">${UI.icon('close')}</button>
      </div>
    </div>`;
  markChips(mvSrc, p);
}
function openViewer(src, i) {
  if (SIZES[mode]) return; // the cube model is 3×3 only
  if (mvSrc && mvSrc !== src) markChips(mvSrc, 0);
  try { mvStart = Cube.apply(Cube.solved(), src.dataset.start || ''); } catch { return; }
  mvSrc = src;
  mvMoves = chipsOf(src).map((c) => c.textContent);
  mvPos = i + 1;
  src.after(viewer);
  viewer.hidden = false;
  renderViewer();
}
function closeViewer() {
  if (!mvSrc) return;
  viewer.hidden = true;
  if (mvSrc.isConnected) markChips(mvSrc, 0);
  mvSrc = null;
}
function stepViewer(act) {
  if (act === 'close') return closeViewer();
  mvPos = { first: 0, prev: Math.max(0, mvPos - 1), next: Math.min(mvMoves.length, mvPos + 1), last: mvMoves.length }[act];
  renderViewer();
}
document.addEventListener('click', (e) => {
  const chip = e.target.closest('.moves > span');
  if (chip && (state === 'idle' || state === 'stopped')) {
    const src = chip.parentElement, i = chipsOf(src).indexOf(chip);
    if (mvSrc === src && mvPos === i + 1) closeViewer(); else openViewer(src, i);
    return;
  }
  const b = e.target.closest('[data-mv]');
  if (b && viewer.contains(b)) stepViewer(b.dataset.mv);
});

// ---------- stats ----------
const bestSolve = (list = solves) => list.reduce((b, s) => (eff(s) !== null && (!b || eff(s) < eff(b)) ? s : b), null);
// WCA trimmed mean of the last n solves; 'DNF' if too many DNFs, null if not enough solves.
function avgOf(n, list = solves) {
  if (list.length < n) return null;
  const vals = list.slice(0, n).map(eff).map((v) => (v === null ? Infinity : v)).sort((a, b) => a - b);
  const trim = n === 5 ? 1 : Math.ceil(n * 0.05);
  const kept = vals.slice(trim, n - trim);
  if (kept.some((v) => v === Infinity)) return 'DNF';
  return kept.reduce((a, b) => a + b, 0) / kept.length;
}
// Plain mean of the last n (mo3); any DNF makes it DNF.
function meanOf(n, list = solves) {
  if (list.length < n) return null;
  const vals = list.slice(0, n).map(eff);
  return vals.includes(null) ? 'DNF' : vals.reduce((a, b) => a + b, 0) / n;
}
// Median of the valid (non-DNF) times; null if none.
function medianOf(vals) {
  if (!vals.length) return null;
  const s = [...vals].sort((a, b) => a - b), h = s.length >> 1;
  return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2;
}
function statsHtml(list, m) {
  const valid = list.map(eff).filter((v) => v !== null);
  const best = valid.length ? Math.min(...valid) : null;
  const mean = valid.length ? valid.reduce((a, b) => a + b, 0) / valid.length : null;
  const median = medianOf(valid);
  const f = (v) => (v === null ? '-' : v === 'DNF' ? 'DNF' : fmt(v));
  const items = m === 'bld'
    ? [['Best', `<span class="best">${f(best)}</span>`], ['mo3', f(meanOf(3, list))], ['ao5', f(avgOf(5, list))],
       ['Success', list.length ? `${valid.length}/${list.length}` : '-'], ['Mean', f(mean)], ['Median', f(median)]]
    : [['Best', `<span class="best">${f(best)}</span>`], ['ao5', f(avgOf(5, list))], ['ao12', f(avgOf(12, list))],
       ['ao100', f(avgOf(100, list))], ['Mean', f(mean)], ['Median', f(median)]];
  return UI.metrics(items);
}
function renderStats() {
  const chron = solves.slice().reverse();
  $('stats').innerHTML = chron.length ? statsHtml(solves, mode) + insightTiles(mode, chron, series(chron, mode)) : '';
}

// ---------- insights (charts) ----------
const dayKey = (t) => { const d = new Date(t); return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`; };
const fmtDate = (t) => new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
const fmtAxis = (ms) => (ms >= 60000 ? fmt(ms).replace(/\.\d+$/, '') : `${+(ms / 1000).toFixed(1)}s`);
function niceStep(range, target) {
  const raw = Math.max(range, 1) / target, p = 10 ** Math.floor(Math.log10(raw)), f = raw / p;
  return (f < 1.5 ? 1 : f < 3 ? 2 : f < 7 ? 5 : 10) * p;
}
// Like niceStep, but clock-friendly (15s, 30s, 1m…) once steps reach 10 seconds
function timeStep(range, target) {
  const step = niceStep(range, target);
  return step < 10000 ? step : [10e3, 15e3, 20e3, 30e3, 60e3, 120e3, 300e3, 600e3, 1200e3, 1800e3, 3600e3].find((t) => t >= step) || step;
}
// Column with a 4px rounded top and a square base
function colPath(x, y, w, h) {
  const r = Math.min(4, h, w / 2);
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}
const tipRow = (c, v, label) => `<div class="r"><i style="--c:${c}"></i><b>${v}</b> ${label}</div>`;

// Running averages and PB in chronological order
function series(chron, m) {
  const vals = chron.map(eff);
  const win = m === 'bld' ? 5 : chron.length >= 12 ? 12 : 5;
  const label = m === 'bld' ? 'mean of last 5 successes' : 'ao' + win;
  const ok = [];
  let best = null;
  const avg = [], pb = [];
  vals.forEach((v, i) => {
    if (v !== null) { ok.push(v); if (best === null || v < best) best = v; }
    pb.push(best);
    if (m === 'bld') { const last = ok.slice(-5); avg.push(last.length >= 3 ? last.reduce((a, b) => a + b, 0) / last.length : null); }
    else { const a = i + 1 >= win ? avgOf(win, chron.slice(i + 1 - win, i + 1)) : null; avg.push(typeof a === 'number' ? a : null); }
  });
  return { vals, avg, pb, label };
}

function insightTiles(m, chron, s) {
  const ok = s.vals.filter((v) => v !== null);
  const tiles = [];
  if (m === 'bld') {
    const last = chron.slice(-10), succ = last.filter((x) => eff(x) !== null).length;
    tiles.push(['Recent success', last.length ? `${Math.round(succ / last.length * 100)}%` : '-', `${succ} of last ${last.length}`]);
    const memo = chron.filter((x) => x.memo_ms != null).slice(-10);
    const am = memo.length ? memo.reduce((a, x) => a + x.memo_ms, 0) / memo.length : null;
    const ae = memo.length ? memo.reduce((a, x) => a + x.time_ms - x.memo_ms, 0) / memo.length : null;
    tiles.push(['Avg memo', am === null ? '-' : fmt(am), memo.length ? `Execution ${fmt(ae)}, last ${memo.length} solves` : 'No memo splits yet']);
  } else {
    const avgs = s.avg.filter((v) => v !== null);
    let imp = ['Improvement', '-', 'Needs 24 solves'];
    if (chron.length >= 24 && avgs.length >= 2) {
      const d = avgs[0] - avgs.at(-1);
      imp = ['Improvement', `<em class="${d >= 0 ? 'up' : 'down'}">${d >= 0 ? '−' : '+'}${fmt(Math.abs(d))}</em>`, `Latest ${s.label} compared with your first`];
    }
    tiles.push(imp);
    const recent = ok.slice(-50);
    const mean = recent.reduce((a, b) => a + b, 0) / (recent.length || 1);
    const sd = Math.sqrt(recent.reduce((a, v) => a + (v - mean) ** 2, 0) / (recent.length || 1));
    tiles.push(['Consistency', recent.length >= 5 ? `±${fmt(sd)}` : '-', `Standard deviation of the last ${Math.min(recent.length, 50)}`]);
  }
  // Day streaks in local time
  const days = new Set(chron.map((x) => dayKey(x.created_at)));
  const d = new Date();
  if (!days.has(dayKey(d))) d.setDate(d.getDate() - 1);
  let cur = 0;
  while (days.has(dayKey(d))) { cur++; d.setDate(d.getDate() - 1); }
  let bestRun = 0, run = 0, prev = null;
  for (const x of chron) {
    const t = new Date(x.created_at); t.setHours(0, 0, 0, 0);
    if (prev === null || t - prev > 36e5 * 30) run = 1; else if (t - prev > 0) run++;
    prev = t; bestRun = Math.max(bestRun, run);
  }
  tiles.push(['Day streak', cur ? `${cur} day${cur === 1 ? '' : 's'}` : '-', `Best: ${bestRun} day${bestRun === 1 ? '' : 's'}`]);
  return UI.metrics(tiles);
}

function progressSvg(root, chron, s, w) {
  const H = 220, L = 46, R = 14, T = 12, B = 26, N = chron.length;
  const [a, b] = root._win ? root._win.range : [0, N - 1], n = b - a + 1;
  const sorted = s.vals.slice(a, b + 1).filter((v) => v !== null).sort((p, q) => p - q);
  if (N < 2 || n < 2 || !sorted.length) return '<p class="ins-empty">Do a couple more solves to see your progression.</p>';
  // Cap the y-range so one disaster solve doesn't flatten everything else
  let hi = Math.min(sorted.at(-1), sorted[Math.floor((sorted.length - 1) * 0.95)] * 1.2), lo = sorted[0];
  if (hi <= lo) hi = lo + 1000;
  const step = timeStep(hi - lo, 4), y0 = Math.floor(lo / step) * step, y1 = Math.ceil(hi / step) * step;
  const x = (i) => L + ((i - a) * (w - L - R)) / (n - 1);
  const y = (v) => T + (1 - (Math.min(v, y1) - y0) / (y1 - y0)) * (H - T - B);
  let g = '';
  for (let v = y0; v <= y1 + 1; v += step) g += `<line class="grid" x1="${L}" x2="${w - R}" y1="${y(v)}" y2="${y(v)}"/><text class="ax" x="${L - 8}" y="${y(v) + 3.5}" text-anchor="end">${fmtAxis(v)}</text>`;
  const xs = niceStep(n, Math.max(2, Math.floor((w - L - R) / 70)));
  for (let i = a; i <= b; i += xs) g += `<text class="ax" x="${x(i)}" y="${H - 6}" text-anchor="middle">${i + 1}</text>`;
  const r = n > 300 ? 1.8 : n > 80 ? 2.5 : 3.5;
  const dots = s.vals.map((v, i) => (v === null || i < a || i > b ? '' : `<circle class="dot${v > y1 ? ' clip' : ''}" cx="${x(i)}" cy="${y(v)}" r="${r}"/>`)).join('');
  const line = (arr, stepped) => {
    let d = '', open = false;
    arr.forEach((v, i) => {
      if (v === null || i < a || i > b) { open = false; return; }
      d += !open ? `M${x(i)},${y(v)}` : stepped ? `H${x(i)}V${y(v)}` : `L${x(i)},${y(v)}`;
      open = true;
    });
    return d;
  };
  const lastAvg = s.avg.findLastIndex((v, i) => v !== null && i <= b && i >= a);
  const end = lastAvg < 0 ? '' : `<circle class="end" cx="${x(lastAvg)}" cy="${y(s.avg[lastAvg])}" r="4.5"/>`;
  root._prog = { x, a, n, L, R, T, H, B, w, chron, s };
  return `<svg class="chart" width="${w}" height="${H}" role="img" aria-label="Solve times, solves ${a + 1} to ${b + 1}">${g}${dots}
    <path class="pbl" d="${line(s.pb, true)}"/><path class="avg" d="${line(s.avg)}"/>${end}
    <line class="xh" y1="${T}" y2="${H - B}" visibility="hidden"/>
    <rect class="sel" y="${T}" height="${H - T - B}" visibility="hidden"/>
    <rect class="hit" data-prog x="${L - 6}" y="0" width="${w - L - R + 12}" height="${H}"/></svg>`;
}

function histSvg(root, s, w) {
  const ok = s.vals.filter((v) => v !== null).sort((a, b) => a - b);
  if (ok.length < 5) return '<p class="ins-empty">Needs at least 5 successful solves.</p>';
  const H = 170, T = 18, B = 24, L = 4, R = 4;
  const hi = Math.min(ok.at(-1), ok[Math.floor((ok.length - 1) * 0.95)] * 1.2);
  const step = timeStep(hi - ok[0], Math.min(16, Math.max(5, Math.floor((w - L - R) / 30))));
  const start = Math.floor(ok[0] / step) * step, nb = Math.max(1, Math.ceil((hi - start) / step) || 1);
  const counts = new Array(nb).fill(0);
  for (const v of ok) counts[Math.min(nb - 1, Math.floor((v - start) / step))]++;
  const max = Math.max(...counts), slot = (w - L - R) / nb, bw = Math.max(2, Math.min(24, slot - 2));
  const top = counts.indexOf(max), every = Math.ceil(46 / slot);
  let g = `<line class="base" x1="${L}" x2="${w - R}" y1="${H - B}" y2="${H - B}"/>`;
  counts.forEach((c, i) => {
    const bx = L + i * slot + (slot - bw) / 2, h = (c / max) * (H - T - B);
    const lo = start + i * step, label = i === nb - 1 && ok.at(-1) >= lo + step ? `${fmtAxis(lo)}+` : `${fmtAxis(lo)}–${fmtAxis(lo + step)}`;
    root._tips.push(`<div class="h">${label}</div>${tipRow('var(--accent)', c, `solve${c === 1 ? '' : 's'}`)}<div class="r dim">${Math.round(c / ok.length * 100)}% of successes</div>`);
    if (c) g += `<path class="bar" d="${colPath(bx, H - B - h, bw, h)}"/>`;
    g += `<rect class="hit" data-t="${root._tips.length - 1}" x="${L + i * slot}" y="${T}" width="${slot}" height="${H - T - B}"/>`;
    if (i === top) g += `<text class="cap" x="${bx + bw / 2}" y="${H - B - h - 6}" text-anchor="middle">${c}</text>`;
    if (i % every === 0) g += `<text class="ax" x="${L + i * slot}" y="${H - 6}" text-anchor="${i ? 'middle' : 'start'}">${fmtAxis(lo)}</text>`;
  });
  return `<svg class="chart" width="${w}" height="${H}" role="img" aria-label="Distribution of solve times">${g}</svg>`;
}

function memoSvg(root, chron, w) {
  const list = chron.filter((x) => x.memo_ms != null).slice(-Math.max(5, Math.min(30, Math.floor(w / 20))));
  if (list.length < 2) return '<p class="ins-empty">Press once mid-solve to split memo from execution.</p>';
  const H = 170, T = 10, B = 24, L = 42, R = 4;
  const max = Math.max(...list.map((x) => x.time_ms)), step = timeStep(max, 3), y1 = Math.ceil(max / step) * step;
  const y = (v) => (v / y1) * (H - T - B), slot = (w - L - R) / list.length, bw = Math.max(3, Math.min(24, slot - 2));
  let g = '';
  for (let v = 0; v <= y1; v += step) g += `<line class="${v ? 'grid' : 'base'}" x1="${L}" x2="${w - R}" y1="${H - B - y(v)}" y2="${H - B - y(v)}"/><text class="ax" x="${L - 8}" y="${H - B - y(v) + 3.5}" text-anchor="end">${fmtAxis(v)}</text>`;
  list.forEach((s, i) => {
    const bx = L + i * slot + (slot - bw) / 2, hm = y(s.memo_ms), he = y(s.time_ms - s.memo_ms);
    root._tips.push(`<div class="h">${fmtDate(s.created_at)}${s.penalty === 'DNF' ? ', DNF' : ''}</div>${tipRow('var(--accent)', fmt(s.memo_ms), 'memo')}${tipRow('var(--good)', fmt(s.time_ms - s.memo_ms), 'exec')}<div class="r dim">${fmt(s.time_ms)} total</div>`);
    g += `<g class="${s.penalty === 'DNF' ? 'dnf' : ''}"><rect class="seg-m" x="${bx}" y="${H - B - hm}" width="${bw}" height="${hm}"/>`;
    if (he > 2) g += `<path class="seg-e" d="${colPath(bx, H - B - hm - he, bw, he - 2)}"/>`;
    g += `</g><rect class="hit" data-t="${root._tips.length - 1}" x="${L + i * slot}" y="${T}" width="${slot}" height="${H - T - B}"/>`;
  });
  g += `<text class="ax" x="${L}" y="${H - 6}">older</text><text class="ax" x="${w - R}" y="${H - 6}" text-anchor="end">latest</text>`;
  return `<svg class="chart" width="${w}" height="${H}" role="img" aria-label="Memo and execution time per attempt">${g}</svg>`;
}

function activitySvg(root, chron, w) {
  const counts = new Map();
  for (const x of chron) { const k = dayKey(x.created_at); counts.set(k, (counts.get(k) || 0) + 1); }
  const C = 12, S = 15, L = 28, T = 16, weeks = Math.max(8, Math.min(53, Math.floor((w - L) / S)));
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const start = new Date(today); start.setDate(start.getDate() - ((today.getDay() + 6) % 7) - (weeks - 1) * 7);
  const max = Math.max(1, ...counts.values());
  let g = ['Mon', '', 'Wed', '', 'Fri', '', ''].map((d, r) => (d ? `<text class="ax" x="0" y="${T + r * S + 9.5}">${d}</text>` : '')).join('');
  let lastMonth = -1;
  for (let c = 0; c < weeks; c++) {
    const wk = new Date(start); wk.setDate(wk.getDate() + c * 7);
    if (wk.getMonth() !== lastMonth && c < weeks - 2) { g += `<text class="ax" x="${L + c * S}" y="10">${wk.toLocaleDateString(undefined, { month: 'short' })}</text>`; lastMonth = wk.getMonth(); }
    for (let r = 0; r < 7; r++) {
      const d = new Date(wk); d.setDate(d.getDate() + r);
      if (d > today) break;
      const n = counts.get(dayKey(d)) || 0, lv = n ? Math.ceil((n / max) * 4) : 0;
      root._tips.push(`<div class="h">${d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })}</div><div class="r"><b>${n}</b> solve${n === 1 ? '' : 's'}</div>`);
      g += `<rect class="cell lv${lv}" data-t="${root._tips.length - 1}" x="${L + c * S}" y="${T + r * S}" width="${C}" height="${C}" rx="3"/>`;
    }
  }
  return `<svg class="chart" width="${L + weeks * S}" height="${T + 7 * S}" role="img" aria-label="Solves per day, last ${weeks} weeks">${g}</svg>`;
}

const legend = (items) => `<div class="legend">${items.map(([c, l, kind]) => `<span><i class="${kind || 'ln'}" style="--c:${c}"></i>${l}</span>`).join('')}</div>`;

// Renders tiles and charts into root; widths are measured after the skeleton is in the DOM
function renderInsights(root, list, m) {
  root._args = [list, m];
  root._tips = [];
  root._prog = null;
  if (root._win?.list !== list) root._win = null;
  if (!list.length) { root.innerHTML = ''; return; }
  const chron = list.slice().reverse();
  const s = series(chron, m);
  const wide = (root.clientWidth || root.parentElement.clientWidth) >= 640; // an empty root is hidden
  root.innerHTML = `${root.id === 'insights' ? '' : insightTiles(m, chron, s) /* the timer page has these in its stats card */}
    <div class="group ins-chart"><div class="group-head"><h2>Progression</h2><button type="button" class="zoom-reset"${root._win ? '' : ' hidden'}>Reset zoom</button>${legend([['var(--dim)', 'solve', 'dt'], ['var(--accent)', s.label], ['var(--warn)', 'PB']])}</div><div class="plot" data-k="prog"></div></div>
    <div class="ins-grid${wide ? ' two' : ''}">
      <div class="group ins-chart"><div class="group-head"><h2>${m === 'bld' ? 'Memo and execution' : 'Distribution'}</h2>${m === 'bld' ? legend([['var(--accent)', 'memo', 'sq'], ['var(--good)', 'exec', 'sq'], ['var(--dim)', 'faded is DNF', 'sq dim']]) : ''}</div><div class="plot" data-k="${m === 'bld' ? 'memo' : 'hist'}"></div></div>
      <div class="group ins-chart"><div class="group-head"><h2>Activity</h2><div class="legend heat">less${[0, 1, 2, 3, 4].map((l) => `<i class="lv${l}"></i>`).join('')}more</div></div><div class="plot" data-k="act"></div></div>
    </div><div class="tip" hidden></div>`;
  for (const el of root.querySelectorAll('.plot')) {
    const w = Math.max(220, el.clientWidth || 600);
    el.innerHTML = { prog: () => progressSvg(root, chron, s, w), hist: () => histSvg(root, s, w), memo: () => memoSvg(root, chron, w), act: () => activitySvg(root, chron, w) }[el.dataset.k]();
  }
}

function showTip(root, html, e) {
  const tip = root.querySelector('.tip'), box = root.getBoundingClientRect();
  tip.innerHTML = html;
  tip.hidden = false;
  let left = e.clientX - box.left + 14;
  if (left + tip.offsetWidth > box.width) left = e.clientX - box.left - tip.offsetWidth - 14;
  tip.style.left = `${Math.max(0, left)}px`;
  tip.style.top = `${e.clientY - box.top - tip.offsetHeight - 12}px`;
}
function hideTip(root) {
  const tip = root.querySelector('.tip');
  if (tip) tip.hidden = true;
  root.querySelector('.xh')?.setAttribute('visibility', 'hidden');
  root.querySelector('.hover')?.classList.remove('hover');
}
const progIndex = (p, svgX) => p.a + Math.max(0, Math.min(p.n - 1, Math.round(((svgX - p.L) / (p.w - p.L - p.R)) * (p.n - 1))));
// Drag across the progression graph (mouse or touch) to zoom into that range of solves
function onProgDrag(root, e) {
  const d = root._drag, p = root._prog;
  if (!d || !p || e.pointerId !== d.id) return;
  const svgX = e.clientX - d.left;
  if (e.type === 'pointermove') {
    if (!d.on && Math.abs(svgX - d.x0) < 8) return;
    d.on = true;
    hideTip(root);
    const sel = root.querySelector('.sel'), lo = Math.max(p.L, Math.min(d.x0, svgX)), hi = Math.min(p.w - p.R, Math.max(d.x0, svgX));
    sel.setAttribute('x', lo); sel.setAttribute('width', Math.max(0, hi - lo)); sel.setAttribute('visibility', 'visible');
    return;
  }
  root._drag = null;
  root.querySelector('.sel')?.setAttribute('visibility', 'hidden');
  if (e.type !== 'pointerup' || !d.on) return;
  const i0 = progIndex(p, Math.min(d.x0, svgX)), i1 = progIndex(p, Math.max(d.x0, svgX));
  if (i1 - i0 < 1) return;
  root._win = { list: root._args[0], range: [i0, i1] };
  renderInsights(root, ...root._args);
}
function onInsightPointer(e) {
  const root = e.currentTarget;
  if (root._drag?.on) return;
  if (e.type === 'pointerdown' && e.target.matches?.('[data-prog]') && e.isPrimary && (e.pointerType !== 'mouse' || e.button === 0)) {
    root._drag = { id: e.pointerId, x0: e.clientX - e.target.ownerSVGElement.getBoundingClientRect().left, left: e.target.ownerSVGElement.getBoundingClientRect().left, on: false };
    e.target.setPointerCapture?.(e.pointerId);
  }
  const hit = e.target.closest?.('[data-t], [data-prog]');
  root.querySelector('.hover')?.classList.remove('hover');
  if (!hit) { hideTip(root); return; }
  if (hit.hasAttribute('data-t')) {
    if (hit.classList.contains('cell')) hit.classList.add('hover');
    else if (hit.previousElementSibling?.matches('.bar, g')) hit.previousElementSibling.classList.add('hover');
    return showTip(root, root._tips[hit.dataset.t], e);
  }
  // Crosshair snaps to the nearest solve
  const p = root._prog, svgX = e.clientX - hit.ownerSVGElement.getBoundingClientRect().left;
  const i = progIndex(p, svgX);
  const xh = root.querySelector('.xh');
  xh.setAttribute('x1', p.x(i)); xh.setAttribute('x2', p.x(i)); xh.setAttribute('visibility', 'visible');
  const sv = p.chron[i], f = (v) => (v === null ? '-' : fmt(v));
  showTip(root, `<div class="h">Solve ${i + 1}, ${fmtDate(sv.created_at)}</div>${tipRow('var(--text)', fmtSolve(sv), 'solve')}${tipRow('var(--accent)', f(p.s.avg[i]), p.s.label)}${tipRow('var(--warn)', f(p.s.pb[i]), 'PB')}`, e);
}
for (const id of ['insights', 'profile-insights']) {
  const root = $(id);
  root.addEventListener('pointermove', onInsightPointer);
  root.addEventListener('pointerdown', onInsightPointer);
  root.addEventListener('pointerleave', () => { if (!root._drag?.on) hideTip(root); });
  for (const t of ['pointermove', 'pointerup', 'pointercancel']) root.addEventListener(t, (e) => onProgDrag(root, e));
  root.addEventListener('click', (e) => {
    if (!e.target.closest?.('.zoom-reset')) return;
    root._win = null;
    renderInsights(root, ...root._args);
  });
}
let resizeT = 0;
window.addEventListener('resize', () => {
  clearTimeout(resizeT);
  resizeT = setTimeout(() => { for (const id of ['insights', 'profile-insights']) { const r = $(id); if (r._args && r.offsetParent) renderInsights(r, ...r._args); } }, 150);
});

// ---------- sessions (a new one starts after an hour without solves) ----------
const SESSION_GAP = 60 * 60e3;
let showAllSessions = false;
// Newest first, like the solve list
function sessionsOf(list) {
  const out = [];
  for (const s of list) {
    const cur = out.at(-1);
    if (cur && cur.start - s.created_at <= SESSION_GAP) { cur.solves.push(s); cur.start = s.created_at; }
    else out.push({ solves: [s], start: s.created_at, end: s.created_at });
  }
  return out;
}
const fmtClock = (t) => new Date(t).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
function sessionDay(t) {
  const d = new Date(t), now = new Date(), y = new Date(); y.setDate(y.getDate() - 1);
  if (d.toDateString() === now.toDateString()) return 'Today';
  if (d.toDateString() === y.toDateString()) return 'Yesterday';
  return d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', ...(d.getFullYear() !== now.getFullYear() && { year: 'numeric' }) });
}
const sessionLabel = (ss) => `${sessionDay(ss.start)} ${fmtClock(ss.start)}${ss.end - ss.start >= 60e3 ? `–${fmtClock(ss.end)}` : ''}`;
function bestRolling(n, list) {
  let best = null;
  for (let i = 0; i + n <= list.length; i++) { const a = avgOf(n, list.slice(i, i + n)); if (typeof a === 'number' && (best === null || a < best)) best = a; }
  return best;
}
function sessionSummary(ss, m) {
  const valid = ss.solves.map(eff).filter((v) => v !== null);
  return {
    n: ss.solves.length,
    ok: valid.length,
    best: valid.length ? Math.min(...valid) : null,
    mean: valid.length ? valid.reduce((a, b) => a + b, 0) / valid.length : null,
    median: medianOf(valid),
    avg: m === 'bld' ? null : bestRolling(5, ss.solves),
  };
}
function renderSessions() {
  const root = $('sessions');
  const all = sessionsOf(solves);
  if (!all.length) { root.innerHTML = ''; return; }
  const f = (v) => (v === null ? '-' : v === 'DNF' ? 'DNF' : fmt(v));
  const shown = showAllSessions ? all : all.slice(0, 5);
  const rows = shown.map((ss) => {
    const x = sessionSummary(ss, mode);
    const last = mode === 'bld' ? `${x.ok}/${x.n}` : f(x.avg);
    return `<tr><td>${sessionLabel(ss)}</td><td>${x.n}</td><td>${f(x.best)}</td><td>${f(x.mean)}</td><td>${last}</td></tr>`;
  }).join('');
  root.innerHTML = `<div class="group">
    <div class="group-head"><h2 title="A new session starts after an hour without solves">Sessions</h2></div>
    <div class="table-wrap"><table><thead><tr><th>Session</th><th>Solves</th><th>Best</th><th>Mean</th><th>${mode === 'bld' ? 'Success' : 'Best ao5'}</th></tr></thead><tbody>${rows}</tbody></table></div>
    ${all.length > 5 ? `<button type="button" class="sess-more">${showAllSessions ? 'Show fewer' : `Show all ${all.length}`}</button>` : ''}
  </div>`;
}
$('sessions').onclick = (e) => { if (e.target.closest('.sess-more')) { showAllSessions = !showAllSessions; renderSessions(); } };

// ---------- cross trainer ----------
const crossMoves = (n) => `${n} move${String(n) === '1' ? '' : 's'}`;
// Normal random scrambles, redrawn until the cross needs one of the selected move counts
function genCrossScramble() {
  const sel = trainSel.wcross;
  for (;;) {
    const s = genScramble(), n = Cube.crossLength(s);
    if (n && (!sel.size || sel.has(String(n)))) return s;
  }
}
// Planning the cross is the exercise, so the solution stays hidden until asked for
function hideCrossSolution() {
  $('train-sol').innerHTML = `<em class="scr-label">Best: ${crossMoves(trainCase)}</em><button type="button" id="cross-reveal">Show solution</button>`;
}
// Way out of a wrong cross or scramble: same scramble again, stepped through from a solved cube so every move can be compared
$('cross-restart').onclick = (e) => {
  e.target.blur();
  if (mode !== 'wcross' || state !== 'idle') return;
  closeViewer();
  hideCrossSolution();
  resetTimer();
  openViewer($('scramble'), -1);
};
$('train-sol').onclick = (e) => {
  if (!e.target.closest('#cross-reveal')) return;
  const sol = $('train-sol');
  sol.dataset.start = scramble;
  sol.innerHTML = `<em class="scr-label">Best: ${crossMoves(trainCase)}</em>${chips(Cube.crossSolution(scramble))}`;
};

// ---------- alg trainer ----------
const caseById = (set, id) => ALGS[set].find((c) => c[0] === id);
// Disguised OLL setups: built from other OLL and PLL algs, so the setup doesn't give the case away (the plain setup is
// the alg backwards). They only make the OLL case, so after the alg a PLL finishes the cube.
const DISGUISE_SETS = new Set(['oll', 'oll2']);
const DISGUISE_POOL = [...ALGS.oll, ...ALGS.pll].map((c) => c[2]);
const FINISH_PLLS = ALGS.pll.map((c) => [c[1], c[2]]);
let disguiseOn = localStorage.getItem('train-disguise') === '1';
// { setup, oll, pre, aligned, name, pll } or null for a plain setup
function disguisedCase(set, alg) {
  if (!disguiseOn || !DISGUISE_SETS.has(set)) return null;
  const d = Cube.disguise(alg, DISGUISE_POOL), f = d && Cube.finish(d.state, alg, FINISH_PLLS);
  return f ? { setup: d.setup, ...f } : null;
}
// The PLL that finishes a disguised case, as chips after a label (nothing when the alg already solves the cube)
const finishText = (dis) => (dis.name ? `then ${dis.name} perm` : 'then');
const finishChips = (dis, cls) => (dis.pll ? `<em class="${cls}">${finishText(dis)}</em>` + chips(dis.pll) : '');
function syncDisguise() {
  document.body.toggleAttribute('data-disguise', disguiseOn && DISGUISE_SETS.has(mode));
  $('train-disguise').setAttribute('aria-pressed', String(disguiseOn));
}
$('train-disguise').onclick = (e) => {
  e.target.blur();
  if (state !== 'idle' && state !== 'stopped') return;
  disguiseOn = !disguiseOn;
  localStorage.setItem('train-disguise', disguiseOn ? '1' : '0');
  syncDisguise();
  closeViewer();
  if (learning()) { if (lesson && lesson.lv >= 3 && !lesson.picked) pickLesson(lesson); learnV++; render(); } else newScramble();
};
const diagrams = new Map();
function caseSvg(set, id, size) {
  if (set === 'wcross') return `<i class="cross-n" style="--s:${size}px">${id}</i>`;
  const k = `${set}:${id}:${size}`;
  if (!diagrams.has(k)) {
    const [, , alg, style] = caseById(set, id);
    const state = Cube.apply(Cube.solved(), Cube.fmtMoves(Cube.invert(Cube.faceMoves(alg))));
    diagrams.set(k, Cube.llSvg(state, style || (set.startsWith('oll') ? 'oll' : 'pll'), size));
  }
  return diagrams.get(k);
}
function loadSel(set) {
  try { const v = JSON.parse(localStorage.getItem('train-sel-' + set)); if (Array.isArray(v)) return new Set(v); } catch { /* fall through */ }
  return new Set(ALGS[set].map((c) => c[0]));
}
const trainSel = Object.fromEntries([...TRAIN].map((set) => [set, loadSel(set)]));
const saveSel = (set) => localStorage.setItem('train-sel-' + set, JSON.stringify([...trainSel[set]]));
// Per case: attempts, best, mean of the last 5 successes, DNFs
function caseStats(list) {
  const by = new Map();
  for (const s of list) if (s.case_id) (by.get(s.case_id) || by.set(s.case_id, []).get(s.case_id)).push(s);
  const out = new Map();
  for (const [id, arr] of by) {
    const ok = arr.map(eff).filter((v) => v !== null), recent = ok.slice(0, 5);
    out.set(id, { n: arr.length, dnf: arr.length - ok.length, best: ok.length ? Math.min(...ok) : null, avg: recent.length ? recent.reduce((a, b) => a + b, 0) / recent.length : null });
  }
  return out;
}
// Weighted pick: untried and slow cases come up more, never the same case twice in a row
function pickCase() {
  const sel = ALGS[mode].filter((c) => trainSel[mode].has(c[0]));
  const cases = sel.length ? sel : ALGS[mode];
  const st = caseStats(solves), avgs = [...st.values()].map((x) => x.avg).filter((v) => v !== null);
  const mean = avgs.length ? avgs.reduce((a, b) => a + b, 0) / avgs.length : 1;
  const w = cases.map(([id]) => {
    if (id === trainCase && cases.length > 1) return 0;
    const x = st.get(id);
    return !x || x.avg === null ? 2.5 : Math.min(4, (x.avg / mean) ** 2) + (x.dnf ? 0.5 : 0);
  });
  let r = Math.random() * w.reduce((a, b) => a + b, 0);
  return cases.find((_, i) => (r -= w[i]) <= 0) || cases.at(-1);
}
function renderCaseGrid() {
  const sel = trainSel[mode], total = ALGS[mode].length;
  $('train-pick').textContent = `Choose cases (${sel.size || total} of ${total})`;
  $('train-count').textContent = sel.size ? `${sel.size} of ${total} selected` : `None selected, so you get all ${total}`;
  if ($('train-cases').hidden) return;
  $('train-grid').innerHTML = ALGS[mode].map(([id, name]) => `<button type="button" class="case" data-case="${id}" aria-pressed="${sel.has(id)}">${caseSvg(mode, id, 64)}<span>${name}</span></button>`).join('');
}
function renderTrainer() {
  segSelect('train-set', 'set', mode);
  renderCaseGrid();
  const st = caseStats(solves), f = (v) => (v === null ? 'DNF' : fmt(v));
  const rows = ALGS[mode].filter(([id]) => st.has(id)).map(([id, name, alg]) => ({ id, name, alg, ...st.get(id) }))
    .sort((a, b) => (b.avg ?? 1e12) - (a.avg ?? 1e12));
  const valid = solves.map(eff).filter((v) => v !== null);
  const mean = valid.length ? fmt(valid.reduce((a, b) => a + b, 0) / valid.length) : '-';
  const root = $('train-stats');
  root.innerHTML = !solves.length ? '' : `${UI.metrics([['Attempts', solves.length], ['Cases seen', `${st.size} of ${ALGS[mode].length}`], ['Mean', mean]])}
    ${rows.length ? `<div class="group"><div class="group-head"><h2 title="Mean of the last 5 solves per case">Slowest cases</h2></div>
    <ul class="list">${rows.map((r) => `<li>${UI.row({
      lead: caseSvg(mode, r.id, 44), title: r.name, sub: r.alg ? `<code>${esc(r.alg)}</code>` : '',
      end: `<span class="row-note">${r.n} solve${r.n === 1 ? '' : 's'}${r.dnf ? `, ${r.dnf} DNF` : ''}</span><b class="row-value">${f(r.avg)}</b>`,
    })}</li>`).join('')}</ul></div>` : ''}`;
}
function showTrainLast(s) {
  const c = caseById(s.mode, s.case_id);
  if (!c) return;
  const el = $('train-last');
  el.hidden = false;
  const cross = s.mode === 'wcross';
  const alg = cross ? Cube.crossSolution(s.scramble) : c[2];
  const start = cross ? s.scramble : Cube.fmtMoves(Cube.invert(Cube.faceMoves(alg)));
  el.innerHTML = `<div class="tl">${caseSvg(s.mode, c[0], 76)}<div class="tl-body"><h2>${cross ? `Shortest solution: ${crossMoves(c[1])}` : c[1]}</h2><div class="alg moves" data-start="${esc(start)}">${chips(alg)}</div></div></div>`;
}
$('train-set').onclick = (e) => {
  const b = e.target.closest('button');
  if (!b || b.dataset.set === mode) return;
  trainSet = b.dataset.set;
  localStorage.setItem('train-set', trainSet);
  setMode(trainSet);
};
$('train-pick').onclick = () => {
  const open = $('train-cases').hidden;
  $('train-cases').hidden = !open;
  $('train-pick').setAttribute('aria-expanded', String(open));
  renderCaseGrid();
};
$('train-grid').onclick = (e) => {
  const b = e.target.closest('[data-case]');
  if (!b) return;
  const sel = trainSel[mode], id = b.dataset.case;
  if (sel.has(id)) sel.delete(id); else sel.add(id);
  saveSel(mode);
  renderCaseGrid();
};
const setSel = (ids) => { trainSel[mode] = new Set(ids); saveSel(mode); renderCaseGrid(); newScramble(); };
$('train-all').onclick = () => setSel(ALGS[mode].map((c) => c[0]));
$('train-none').onclick = () => setSel([]);
$('train-slow').onclick = () => {
  const st = caseStats(solves);
  setSel(ALGS[mode].map((c) => c[0]).sort((a, b) => (st.get(b)?.avg ?? 1e12) - (st.get(a)?.avg ?? 1e12)).slice(0, 5));
};

// ---------- learn mode (2-look sets) ----------
// Teaches one case at a time. Each case moves up a level when it goes well and back down when it doesn't:
// 1 guided (the moves shown, step by step), 2 from memory, 3 recognise it from a random angle, 4 learned (spaced review).
// A new case is only added while fewer than MAX_LEARNING cases are still being learned (from memory or recognize).
// A session covers the
// current set or, with "OLL + PLL", both 2-look sets mixed. Progress is kept per set (so both views share it), on this device.
const LEVEL_NAME = ['New', 'Guided', 'From memory', 'Recognize', 'Learned'];
const GUIDED_REPS = 3, RECALL_STREAK = 2, RECOGNIZE_STREAK = 3, MAX_LEARNING = 2;
const AUF = ['', 'U', 'U2', "U'"];
const SET_SHORT = { oll2: 'OLL', pll2: 'PLL' };
let learnOn = localStorage.getItem('train-learn') === '1';
let learnBoth = localStorage.getItem('learn-both') === '1';
const learning = () => learnOn && !!LEARN[mode];
const scopeSets = () => (learnBoth ? Object.keys(LEARN) : [mode]);
const learnProg = {};
let lesson = null; // { set, id, lv, pre, post, dis (disguised setup or null), setup, picked, peeked, oops }
let learnLast = ''; // set:id of the previous lesson, so the same case doesn't come twice in a row
let learnFlash = null; // { ok, text } about the previous lesson
let learnV = 0; // bumped on every change, so a render from elsewhere (e.g. solves loading) keeps the viewer open
function prog(set) {
  if (!learnProg[set]) {
    let p = null;
    try { p = JSON.parse(localStorage.getItem('learn-' + set)); } catch { /* start fresh */ }
    if (!p || typeof p !== 'object' || typeof p.cases !== 'object') p = { turn: 0, cases: {} };
    for (const id of LEARN[set].order) p.cases[id] = { lv: 0, reps: 0, streak: 0, miss: 0, due: 0, ...p.cases[id] };
    learnProg[set] = p;
  }
  return learnProg[set];
}
const saveProg = (set) => localStorage.setItem('learn-' + set, JSON.stringify(prog(set)));
const caseOf = (it) => prog(it.set).cases[it.id];
const keyOf = (it) => `${it.set}:${it.id}`;
// Cases in the session in teaching order; with both sets, OLL and PLL cases take turns
function scopeItems() {
  const lists = scopeSets().map((set) => LEARN[set].order.map((id) => ({ set, id }))), out = [];
  for (let i = 0; lists.some((l) => i < l.length); i++) for (const l of lists) if (i < l.length) out.push(l[i]);
  return out;
}
// Case name, with its set in front when both sets are mixed (both have an H)
const learnName = (it) => (learnBoth ? `${SET_SHORT[it.set]} ` : '') + caseById(it.set, it.id)[1];
function startCase(it, lv) { Object.assign(caseOf(it), { lv, reps: 0, streak: 0, miss: 0, due: prog(it.set).turn }); }
// Next lesson: a case being guided comes back to back, then a new case if there's room, else the most overdue case.
// Each set counts its own turns, so "overdue" is measured against the case's own set.
function pickLesson(want = null) {
  const all = scopeItems(), lvOf = (it) => caseOf(it).lv, late = (it) => caseOf(it).due - prog(it.set).turn;
  let it = want;
  if (it && !lvOf(it)) startCase(it, 1);
  if (!it) it = all.find((x) => lvOf(x) === 1);
  if (!it) {
    const fresh = all.find((x) => !lvOf(x));
    const busy = all.filter((x) => lvOf(x) === 2 || lvOf(x) === 3).length;
    if (fresh && busy < MAX_LEARNING) { it = fresh; startCase(it, 1); }
  }
  if (!it) {
    const seen = all.filter((x) => lvOf(x) >= 2), pool = seen.length > 1 ? seen.filter((x) => keyOf(x) !== learnLast) : seen;
    it = pool.reduce((a, b) => (late(b) < late(a) || (late(b) === late(a) && lvOf(b) < lvOf(a)) ? b : a));
  }
  const { set, id } = it, lv = lvOf(it), rnd = lv >= 3, r4 = () => (rnd ? Math.floor(Math.random() * 4) : 0);
  // Guided and from-memory cases are set up the way they're held; from level 3 on at a random angle
  const pre = r4(), post = r4(), alg = caseById(set, id)[2], dis = rnd ? disguisedCase(set, alg) : null;
  learnLast = keyOf(it);
  saveProg(set);
  lesson = { set, id, lv, pre, post, dis, setup: dis ? dis.setup : Cube.setup(alg, pre, post), picked: null, peeked: false, oops: false };
  learnV++;
}
function gradeLesson(ok) {
  const { set, lv } = lesson, p = prog(set), c = caseOf(lesson), name = learnName(lesson), now = ++p.turn;
  // Time passes for every set in the session, so mixing in the other set doesn't make its cases look less overdue
  for (const s of scopeSets()) if (s !== set) { prog(s).turn++; saveProg(s); }
  let text;
  if (lv === 1) {
    c.reps++;
    if (c.reps < GUIDED_REPS) { c.due = now; text = `${name}: ${c.reps} of ${GUIDED_REPS} guided. Once more with the moves shown.`; }
    else { Object.assign(c, { lv: 2, streak: 0, miss: 0, due: now + 1 }); text = `${name}: guided part done. Next time it's from memory.`; }
  } else if (lv === 2) {
    if (ok) {
      c.streak++;
      c.due = now + 2;
      if (c.streak >= RECALL_STREAK) { Object.assign(c, { lv: 3, streak: 0 }); text = `${name}: you know the moves. Next, recognise it yourself.`; }
      else text = `${name} from memory: ${c.streak} of ${RECALL_STREAK} in a row.`;
    } else {
      Object.assign(c, { streak: 0, miss: c.miss + 1, due: now + 1 });
      if (c.miss >= 2) { Object.assign(c, { lv: 1, reps: GUIDED_REPS - 1, miss: 0, due: now }); text = `${name}: one more go with the moves shown.`; }
      else text = `${name} comes back soon.`;
    }
  } else if (ok) {
    c.streak++;
    if (lv === 3 && c.streak >= RECOGNIZE_STREAK) { Object.assign(c, { lv: 4, streak: 0 }); text = `${name} learned!`; }
    else text = lv === 3 ? `${name}: ${c.streak} of ${RECOGNIZE_STREAK} recognised and solved.` : `${name}: still got it.`;
    // Learned cases come back less and less often
    c.due = now + (c.lv === 4 ? 3 * 2 ** Math.min(c.streak, 4) : 2 + c.streak);
  } else {
    Object.assign(c, { lv: 2, streak: 0, miss: 0, due: now + 1 });
    text = `${name} goes back to practising from memory.`;
  }
  if (ok && lv === 3 && scopeItems().every((x) => caseOf(x).lv === 4)) text += ' That was the last one: every case is learned. Keep reviewing here, or switch to Drill to get faster.';
  learnFlash = { ok: ok || lv === 1, text };
  pickLesson();
}
const learnDiagrams = new Map();
function learnSvg(set, id, size) {
  const k = `${set}:${id}:${size}`;
  if (!learnDiagrams.has(k)) {
    const [, , alg, style] = caseById(set, id);
    const st = Cube.apply(Cube.solved(), Cube.fmtMoves(Cube.invert(Cube.faceMoves(alg))));
    learnDiagrams.set(k, Cube.llSvg(st, style || (set.startsWith('oll') ? 'oll' : 'pll'), size, { yellowTop: true }));
  }
  return learnDiagrams.get(k);
}
// The solution as chips, a small gap between chunks; the U turns before and after line up the random angle
function lessonMoves() {
  const { set, id, pre, post, setup, dis } = lesson, chunks = LEARN[set].cases[id].chunks.split('·').map((g) => g.trim());
  const groups = (dis ? [AUF[dis.pre], ...chunks] : [AUF[(4 - post) % 4], ...chunks, AUF[(4 - pre) % 4]]).filter(Boolean);
  const grp = (g) => chips(g).replace('<span ', '<span class="grp" ');
  return `<div class="alg moves ln-alg" data-start="${esc(setup)}">${groups.map(grp).join('')}${dis && dis.pll ? `<em class="ln-then">${finishText(dis)}</em>${grp(dis.pll)}` : ''}</div>`;
}
// After a disguised setup the case alg leaves a PLL; shown on its own while the case's moves stay hidden
function lessonFinish() {
  const { dis, setup } = lesson;
  if (!dis || !dis.pll) return '';
  const start = `${setup} ${Cube.fmtMoves(Cube.faceMoves(dis.oll))}`;
  return `<p class="ln-label">Then finish the cube <span>${dis.name ? `${esc(dis.name)} perm` : 'U turn'}</span></p>
    <div class="alg moves" data-start="${esc(start)}">${chips(dis.pll)}</div>`;
}
function renderLearn() {
  const root = $('learn');
  if (!lesson || !scopeSets().includes(lesson.set)) pickLesson();
  if (root.dataset.v === String(learnV)) return;
  closeViewer();
  root.dataset.v = learnV;
  const { set, id, lv, picked, peeked } = lesson, c = caseOf(lesson), info = LEARN[set].cases[id];
  // Recognising only asks between cases of the same set: whether the top is all yellow already gives away which
  const choices = LEARN[set].order.filter((x) => prog(set).cases[x].lv >= 1);
  if (lv >= 3 && choices.length < 2 && !picked) lesson.picked = id; // nothing to choose between yet
  const all = scopeItems(), total = all.length, learned = all.filter((x) => caseOf(x).lv === 4).length;
  const name = caseById(set, id)[1], nameOf = (x) => caseById(set, x)[1];
  const tag = learnBoth ? `<span class="ln-sub">${SET_SHORT[set]}</span>` : '';
  const caseBox = (extra = '') => `<div class="ln-case">${learnSvg(set, id, 104)}<div>${extra}</div></div>`;
  const spot = `<p><b>Spot it:</b> ${esc(info.spot)}</p>`, hold = `<p><b>Hold it:</b> ${esc(info.hold)}</p>`;
  let step;
  if (lv === 1) {
    step = `<h3><i>2</i>${c.reps ? '' : UI.badge('New case', 'pb')}${tag}${esc(name)}</h3>
      ${caseBox(spot + hold)}
      <p class="ln-label">The moves <span>guided ${c.reps + 1} of ${GUIDED_REPS}</span></p>
      ${lessonMoves()}
      <p class="note">${esc(info.tip)} Step through with <b>Next</b> (or <kbd>→</kbd>) and copy each move.</p>
      ${lesson.oops ? '<p class="ln-oops">No problem. Solve your cube any way you like, set it up again, and follow the moves from the start. This go doesn\'t count.</p>' : ''}
      <div class="actions"><button type="button" class="primary" data-ln="ok">Done, my cube is solved</button><button type="button" data-ln="oops">Something went wrong</button></div>
      ${c.reps ? '' : '<button type="button" class="link" data-ln="known">I already know this one</button>'}`;
  } else if (lv === 2) {
    step = `<h3><i>2</i>${tag}${esc(name)} <span class="ln-sub">from memory</span></h3>
      ${caseBox(hold + `<p class="ln-streak">${dots(c.streak, RECALL_STREAK)} in a row</p>`)}
      ${peeked ? lessonMoves() + `<p class="note">${esc(info.tip)}</p>` : '<p class="ln-ask">Now solve it without looking at the moves.</p>'}
      <div class="actions">${peeked ? '<button type="button" class="primary" data-ln="help">Done, next case</button>'
        : '<button type="button" class="primary" data-ln="ok">Solved it from memory</button><button type="button" data-ln="peek">Show me the moves</button>'}</div>`;
  } else if (!lesson.picked) {
    step = `<h3><i>2</i>${tag}Which case is it?</h3>
      <p class="ln-ask">Look at the top of your cube${set === 'pll2' ? ' and the sides of the top layer' : ''}, then pick its name.</p>
      <div class="ln-choices">${choices.map((x) => `<button type="button" data-pick="${esc(x)}">${esc(nameOf(x))}</button>`).join('')}</div>`;
  } else {
    const right = lesson.picked === id, dis = lesson.dis, aligned = dis ? dis.aligned : !lesson.post;
    step = `<h3><i>2</i>${tag}${right ? `<span class="ln-yes">Yes,</span> it's ${esc(name)}` : `<span class="ln-no">Not ${esc(nameOf(lesson.picked))}:</span> it's ${esc(name)}`}</h3>
      ${caseBox(`<details${right ? '' : ' open'}><summary>Spot it and hold it</summary>${spot}${hold}</details>
        <p>${aligned ? 'It is already held the right way.' : 'First turn the top layer (U) until it matches the picture.'} Then solve it from memory, ${dis ? (dis.pll ? 'and finish the cube with the moves below: the disguised setup only made the OLL case.' : 'and your cube is solved.') : 'and finish with a U turn if the top isn\'t lined up.'}</p>
        ${lv === 3 ? `<p class="ln-streak">${dots(c.streak, RECOGNIZE_STREAK)} recognised and solved in a row</p>` : ''}`)}
      ${peeked ? lessonMoves() : lessonFinish()}
      <div class="actions">${peeked || !right ? `<button type="button" class="primary" data-ln="help">Done, next case</button>${peeked ? '' : '<button type="button" data-ln="peek">Show me the moves</button>'}`
        : '<button type="button" class="primary" data-ln="ok">Solved it from memory</button><button type="button" data-ln="peek">Show me the moves</button>'}</div>`;
  }
  const hidden = lv >= 3; // don't give the case away on the map while it's being recognised
  const mapOf = (s) => LEARN[s].order.map((x) => {
    const cl = prog(s).cases[x].lv, cur = s === set && x === id && !hidden;
    return `<button type="button" class="case ln-c${cur ? ' cur' : ''}" data-learn-case="${s}:${esc(x)}">${learnSvg(s, x, 52)}<span>${esc(caseById(s, x)[1])}</span><small class="st${cl}">${LEVEL_NAME[cl]}</small></button>`;
  }).join('');
  const sets = scopeSets();
  root.innerHTML = `
    <div class="card ln-head">
    <div class="seg ln-scope" role="tablist" aria-label="What to learn">
      <button type="button" data-scope="one" aria-selected="${!learnBoth}">Only 2-look ${SET_SHORT[mode]}</button>
      <button type="button" data-scope="both" aria-selected="${learnBoth}">OLL + PLL mixed</button>
    </div>
    <div class="ln-top">
      <div class="ln-bar" role="progressbar" aria-label="Cases learned" aria-valuemin="0" aria-valuemax="${total}" aria-valuenow="${learned}"><i style="width:${(100 * learned) / total}%"></i></div>
      <span>${learned} of ${total} learned</span>
    </div>
    ${learnFlash ? `<p class="notice ${learnFlash.ok ? 'good' : 'bad'}">${esc(learnFlash.text)}</p>` : ''}
    <details class="help ln-how"><summary>How learning works</summary>
      <p>${sets.map((s) => esc(LEARN[s].intro)).join(' ')} You learn one case at a time:</p>
      <ol><li><b>Guided.</b> The moves are shown, step by step on a cube. You do it ${GUIDED_REPS} times.</li>
        <li><b>From memory.</b> The moves are hidden; you can still peek.</li>
        <li><b>Recognize.</b> The case comes at a random angle without its name. Pick which one it is, then solve it.${sets.includes('oll2') ? ' Turn on <b>Disguised setups</b> (top) and OLL setups are built from other algs, so they don\'t give the case away.' : ''}</li>
        <li><b>Learned.</b> It comes back now and then so you don't forget it.</li></ol>
      <p>At most ${MAX_LEARNING} cases are being learned at once: a new case is only added once one of them is learned. Mistakes send a case back a step, which is how it's meant to work.
        ${learnBoth ? 'OLL and PLL cases take turns; progress is shared with the OLL-only and PLL-only sessions.' : ''}</p>
    </details>
    </div>
    <div class="group card ln-step">
      <h3><i>1</i>Set up the case</h3>
      <p>Hold your <b>solved</b> cube with <b>yellow on top</b> and <b>green in front</b>, then turn:</p>
      <div class="alg moves">${chips(lesson.setup)}</div>
      <p class="note">Tap a move to see the cube after it. Cube messed up? Solve it and set up again.</p>
    </div>
    <div class="group card ln-step">${step}</div>
    <div class="group card ln-map">
      <div class="group-head"><h2>Your cases</h2><button type="button" data-ln="reset">Start over</button></div>
      ${sets.map((s) => `${learnBoth ? `<h3 class="ln-map-set">2-look ${SET_SHORT[s]}</h3>` : ''}<div class="case-grid">${mapOf(s)}</div>`).join('')}
      <p class="note">Tap a case to practise it next.</p>
    </div>`;
  if (lv === 1) openViewer(root.querySelector('.ln-alg'), -1);
}
const dots = (n, of) => `<span class="ln-dots" aria-label="${n} of ${of}">${Array.from({ length: of }, (_, i) => `<i class="${i < n ? 'on' : ''}"></i>`).join('')}</span>`;
$('learn').onclick = async (e) => {
  const b = e.target.closest('[data-ln], [data-pick], [data-learn-case], [data-scope]');
  if (!b || !lesson) return;
  b.blur();
  if (b.dataset.scope) {
    if ((b.dataset.scope === 'both') === learnBoth) return;
    learnBoth = b.dataset.scope === 'both';
    localStorage.setItem('learn-both', learnBoth ? '1' : '0');
    learnFlash = null;
    if (!scopeSets().includes(lesson.set)) pickLesson();
  } else if (b.dataset.pick) {
    lesson.picked = b.dataset.pick;
    learnFlash = null;
  } else if (b.dataset.learnCase) {
    const [set, id] = b.dataset.learnCase.split(':');
    learnFlash = null;
    pickLesson({ set, id });
  } else {
    const act = b.dataset.ln;
    if (act === 'ok') gradeLesson(!lesson.peeked && (lesson.lv < 3 || lesson.picked === lesson.id));
    else if (act === 'help') gradeLesson(false);
    else if (act === 'peek') lesson.peeked = true;
    else if (act === 'oops') lesson.oops = true;
    else if (act === 'known') {
      startCase(lesson, 3);
      saveProg(lesson.set);
      learnFlash = { ok: true, text: `${learnName(lesson)}: skipped ahead. Prove it by recognising it a few times.` };
      pickLesson();
    } else if (act === 'reset') {
      const sets = scopeSets(), n = scopeItems().length;
      const what = sets.length > 1 ? `all ${n} cases of 2-look OLL and PLL` : `all ${n} cases of 2-look ${SET_SHORT[sets[0]]}`;
      if (!await askConfirm('Start over?', `Forget your progress on ${what}? Your drill times are kept.`, 'Start over')) return;
      for (const s of sets) { localStorage.removeItem('learn-' + s); delete learnProg[s]; }
      learnFlash = null;
      learnLast = '';
      pickLesson();
    }
  }
  learnV++;
  renderLearn();
  if (b.dataset.scope || b.dataset.pick || b.dataset.ln === 'peek' || b.dataset.ln === 'oops') return;
  $('learn').scrollIntoView({ block: 'start', behavior: 'smooth' });
};
function syncLearn() {
  document.body.toggleAttribute('data-learn', learning());
  segSelect('train-how', 'how', learnOn ? 'learn' : 'drill');
}
$('train-how').onclick = (e) => {
  const b = e.target.closest('button');
  if (!b || (state !== 'idle' && state !== 'stopped') || (b.dataset.how === 'learn') === learnOn) return;
  learnOn = b.dataset.how === 'learn';
  localStorage.setItem('train-learn', learnOn ? '1' : '0');
  closeViewer();
  syncLearn();
  learnV++;
  render();
  if (!learnOn) newScramble();
};

// ---------- API ----------
async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 401 && url.startsWith('/api/solves')) { showAuth(); throw new Error('Logged out'); }
  if (!res.ok) throw Object.assign(new Error((await res.json().catch(() => ({}))).error || res.statusText), { status: res.status });
  return res.json();
}
const cacheKey = (m) => `solves:${$('who').textContent}:${m}`;
async function load() {
  const m = mode;
  let list;
  try {
    list = await api('GET', `/api/solves?mode=${m}`);
    try { localStorage.setItem(cacheKey(m), JSON.stringify(list.slice(0, 2000))); } catch { /* storage full */ }
  } catch (e) {
    // Offline or mid-deploy: show the last copy we saw
    if (e.status === 401) throw e;
    try { list = JSON.parse(localStorage.getItem(cacheKey(m))); } catch { list = null; }
    if (!list) throw e;
  }
  if (m !== mode) return; // tab switched while loading
  // Keep queued solves that haven't reached the server yet on top
  const saved = new Set(list.map((s) => s.client_id).filter(Boolean));
  solves = [...pendingFor(m).filter((p) => !saved.has(p.client_id)), ...list];
  render();
}

// ---------- list ----------
const penClass = (s) => (s.penalty === 'DNF' ? 'dnf' : s.penalty === '+2' ? 'p2' : '');
const plain = (t) => `<span>${t}</span>`;
// Memo letters and whether they were right, for blindfolded solves
function memoDetail(s) {
  if (!s.edges && !s.corners) return '';
  const chk = memoCheck(s);
  return plain(`Edges <b>${esc(s.edges || '–')}</b>`) + plain(`Corners <b>${esc(s.corners || '–')}</b>`)
    + (!chk ? '' : chk.ok ? '<span class="good">Memo correct</span>' : `<span class="bad">Memo should be ${chk.e} and ${chk.c}</span>`);
}
const memoSplit = (s) => (s.memo_ms == null ? '' : plain(`Memo ${fmt(s.memo_ms)}`) + plain(`Execution ${fmt(s.time_ms - s.memo_ms)}`));
function solveRow(s, n, isPb, { attrs = '', sub = '', end = '' } = {}) {
  const c = s.case_id && caseById(s.mode, s.case_id);
  return UI.row({
    lead: n, attrs, sub: memoSplit(s) + (c ? plain(c[1]) : '') + sub,
    title: `<span class="time ${penClass(s)}">${fmtSolve(s)}</span>${isPb ? UI.badge('PB', 'pb') : ''}${s.pending ? UI.badge('Saving') : ''}`, end,
  });
}
// Share any solve: time, scramble and (for trainer solves) the case
const MODE_NAMES = { 222: '2×2', 333: '3×3', 444: '4×4', 555: '5×5', 666: '6×6', 777: '7×7', bld: 'Blindfolded', cross: 'White cross', f2l: 'F2L', ollstep: 'OLL', wcross: 'White cross trainer', oll2: '2-look OLL', pll2: '2-look PLL', oll: 'OLL', pll: 'PLL' };
function solveShareText(s) {
  const c = s.case_id && caseById(s.mode, s.case_id);
  const when = `${fmtDate(s.created_at)}`;
  const time = s.penalty === 'DNF' ? 'DNF 😬' : `⏱ ${fmtSolve(s)}`;
  return `Cube Timer · ${MODE_NAMES[s.mode] || s.mode}${c ? ` · ${c[1]}` : ''} · ${when}\n${time}\nScramble: ${s.scramble}\nCan you beat it?`;
}
async function shareSolve(s, btn) {
  const text = solveShareText(s), url = location.origin;
  try {
    if (canShare()) await navigator.share({ title: 'Cube Timer solve', text, url });
    else {
      await navigator.clipboard.writeText(`${text}\n${url}`);
      const label = btn.textContent;
      btn.textContent = 'Copied';
      setTimeout(() => { btn.textContent = label; }, 1500);
    }
  } catch { /* share sheet dismissed */ }
}
let solveSort = localStorage.getItem('solve-sort') === 'fastest' ? 'fastest' : 'newest';
$('solve-sort').value = solveSort;
$('solve-sort').onchange = (e) => { solveSort = e.target.value; localStorage.setItem('solve-sort', solveSort); render(); };
function render() {
  if (learning()) { renderTrainer(); renderLearn(); return; }
  if (isTrain()) renderTrainer();
  else {
    renderStats();
    renderInsights($('insights'), solves, mode);
    renderSessions();
  }
  renderLast();
  const ul = $('list');
  if (!solves.length) { ul.innerHTML = UI.empty('Your times show up here after your first solve.'); return; }
  const pb = isTrain() ? null : bestSolve();
  // Session dividers above the newest solve of each session
  const byFastest = solveSort === 'fastest';
  const starts = new Map(isTrain() || byFastest ? [] : sessionsOf(solves).map((ss) => [ss.solves[0], ss]));
  const shown = solves.map((s, i) => [s, i]);
  if (byFastest) shown.sort((a, b) => (eff(a[0]) ?? Infinity) - (eff(b[0]) ?? Infinity) || a[1] - b[1]);
  ul.innerHTML = shown.slice(0, solveLimit).map(([s, i]) => {
    const ss = starts.get(s), mean = ss && sessionSummary(ss, mode).mean;
    const head = ss ? `<li class="list-head"><span>${sessionLabel(ss)}</span>${mean === null ? '' : `<span>Mean ${fmt(mean)}</span>`}</li>` : '';
    return `${head}<li>${solveRow(s, solves.length - i, s === pb, { attrs: `data-solve="${i}"` })}</li>`;
  }).join('') + (shown.length > solveLimit ? '<li><button type="button" id="solves-more">Show more</button></li>' : '');
}
const SOLVE_PAGE = 50;
let solveLimit = SOLVE_PAGE;
$('list').onclick = (e) => {
  if (e.target.closest('#solves-more')) { solveLimit += SOLVE_PAGE; render(); return; }
  const b = e.target.closest('[data-solve]');
  if (b && (state === 'idle' || state === 'stopped')) openSolve(solves[b.dataset.solve]);
};

// ---------- actions on one solve ----------
const sameSolve = (a, b) => a === b || (a.id != null && a.id === b.id) || (!!a.client_id && a.client_id === b.client_id);
async function deleteSolve(s) {
  const c = s.case_id && caseById(s.mode, s.case_id);
  const what = `${fmtSolve(s)}${c ? ` (${c[1]})` : ''} from ${sessionDay(s.created_at).replace(/^(Today|Yesterday)$/, (d) => d.toLowerCase())} at ${fmtClock(s.created_at)}`;
  if (!(await askConfirm('Delete this solve?', `${what} will be removed for good.`))) return;
  await removeSolve(s.id);
}
// Penalty and delete buttons under the timer, for the solve that was just finished
let lastSolve = null;
function renderLast() {
  const had = lastSolve, s = had && solves.find((x) => sameSolve(x, had));
  lastSolve = s || null;
  if (had && !s && state === 'idle') timerEl.textContent = '0.00'; // it was deleted
  $('last-actions').hidden = !s;
  $('hint').hidden = !!s;
  if (!s) return;
  for (const b of $('last-actions').children) { b.disabled = !!s.pending; b.setAttribute('aria-pressed', String(b.dataset.last === s.penalty)); }
  if (state === 'idle') timerEl.textContent = fmtSolve(s);
}
function resetTimer() {
  lastSolve = null;
  timerEl.textContent = '0.00';
  renderLast();
}
$('last-actions').onclick = async (e) => {
  const b = e.target.closest('[data-last]'), s = lastSolve;
  if (!b || !s || state !== 'idle') return;
  b.blur();
  if (b.dataset.last !== 'delete') { setPenalty(s.id, s.penalty === b.dataset.last ? null : b.dataset.last); return; }
  deleteSolve(s);
};
let openedSolve = null;
function openSolve(s) {
  openedSolve = s;
  $('solve-time').textContent = fmtSolve(s);
  $('solve-info').innerHTML = plain(`${sessionDay(s.created_at)} ${fmtClock(s.created_at)}`) + memoSplit(s) + memoDetail(s);
  $('solve-scramble').innerHTML = s.scramble ? chips(s.scramble) : '';
  $('solve-use').hidden = isTrain() || !s.scramble;
  $('solve-share').textContent = canShare() ? 'Share' : 'Copy to share';
  for (const b of $('solve-dialog').querySelectorAll('[data-solve-pen]')) {
    b.disabled = !!s.pending;
    b.setAttribute('aria-pressed', String(b.dataset.solvePen === s.penalty));
  }
  $('solve-delete').disabled = !!s.pending;
  if (!$('solve-dialog').open) $('solve-dialog').showModal();
}
$('solve-close').onclick = () => $('solve-dialog').close();
$('solve-dialog').addEventListener('close', closeViewer);
$('solve-dialog').addEventListener('click', async (e) => {
  if (e.target === $('solve-dialog')) { $('solve-dialog').close(); return; }
  const b = e.target.closest('[data-solve-pen]');
  if (!b) return;
  const pen = b.dataset.solvePen;
  await setPenalty(openedSolve.id, openedSolve.penalty === pen ? null : pen);
  const s = solves.find((x) => sameSolve(x, openedSolve));
  if (s && $('solve-dialog').open) openSolve(s);
});
$('solve-share').onclick = (e) => shareSolve(openedSolve, e.currentTarget);
$('solve-delete').onclick = () => { $('solve-dialog').close(); deleteSolve(openedSolve); };
$('solve-use').onclick = () => {
  $('solve-dialog').close();
  if (challenge) { challenge = null; showBanner(); }
  closeViewer();
  scramble = openedSolve.scramble;
  $('scramble').innerHTML = chips(scramble);
  hideMemoResult();
  window.scrollTo({ top: 0, behavior: 'smooth' });
};
// Guests keep solves per mode in localStorage on this device; they're uploaded when the user logs in
const GUEST_KEY = 'guest-solves';
const guestSolves = (() => {
  try { const g = JSON.parse(localStorage.getItem(GUEST_KEY)); return g && typeof g === 'object' && !Array.isArray(g) ? g : {}; } catch { return {}; }
})();
let guestId = Math.min(0, ...Object.values(guestSolves).flat().map((s) => s.id || 0));
function saveGuest() {
  try {
    if (Object.values(guestSolves).some((l) => l.length)) localStorage.setItem(GUEST_KEY, JSON.stringify(guestSolves));
    else localStorage.removeItem(GUEST_KEY);
  } catch { /* storage full */ }
}
const isGuest = () => document.body.dataset.auth === 'guest';
async function setPenalty(id, penalty) {
  if (isGuest()) { solves = guestSolves[mode] = solves.map((s) => (s.id === id ? { ...s, penalty } : s)); saveGuest(); render(); return; }
  try {
    const upd = await api('PATCH', `/api/solves/${id}`, { penalty });
    solves = solves.map((s) => (s.id === id ? upd : s));
    render();
  } catch (e) { alert(e.message); }
}
async function removeSolve(id) {
  if (isGuest()) { solves = guestSolves[mode] = solves.filter((s) => s.id !== id); saveGuest(); render(); return; }
  try { await api('DELETE', `/api/solves/${id}`); solves = solves.filter((s) => s.id !== id); render(); }
  catch (e) { alert(e.message); }
}
// In-app confirm; resolves true only when the confirm button is pressed
function askConfirm(title, text, yes = 'Delete') {
  const dlg = $('confirm-dialog');
  $('confirm-title').textContent = title;
  $('confirm-text').textContent = text;
  $('confirm-yes').textContent = yes;
  dlg.returnValue = '';
  dlg.showModal();
  $('confirm-no').focus();
  return new Promise((done) => dlg.addEventListener('close', () => done(dlg.returnValue === 'yes'), { once: true }));
}
$('confirm-yes').onclick = () => $('confirm-dialog').close('yes');
$('confirm-no').onclick = () => $('confirm-dialog').close();
$('confirm-dialog').addEventListener('click', (e) => { if (e.target === $('confirm-dialog')) $('confirm-dialog').close(); });

// ---------- memo (BLD letters) ----------
const memoInputs = { edges: $('edges'), corners: $('corners') };
const letters = (v) => v.toUpperCase().replace(/[^A-Z]/g, '');

// Re-group letters into pairs, keeping the caret after the same letter
function formatMemo(input) {
  const before = letters(input.value.slice(0, input.selectionStart ?? input.value.length)).length;
  const pairs = letters(input.value).match(/.{1,2}/g) || [];
  const out = pairs.join(' ');
  if (out !== input.value) {
    input.value = out;
    let pos = 0;
    for (let n = 0; pos < out.length && n < before; pos++) if (out[pos] !== ' ') n++;
    input.setSelectionRange(pos, pos);
  }
  localStorage.setItem('memo-' + input.id, out);
  renderMemo();
}
function renderMemo() {
  const e = letters(memoInputs.edges.value).length;
  const c = letters(memoInputs.corners.value).length;
  $('edges-n').textContent = e;
  $('corners-n').textContent = c;
  const card = $('parity-card'), badge = $('parity-state'), check = $('memo-check');
  check.textContent = '';
  check.className = 'memo-check';
  if (!e && !c) { card.className = 'group card parity'; badge.hidden = true; return; }
  const odd = (e || c) % 2 === 1;
  card.className = 'group card parity ' + (odd ? 'needed' : '');
  badge.hidden = !odd;
  badge.textContent = odd ? 'Needed' : '';
  if (e && c && e % 2 !== c % 2) {
    check.textContent = 'Edges and corners must both have an odd or both an even number of letters. Check your memo.';
    check.className = 'memo-check warn';
  }
}
function clearMemo() {
  for (const i of Object.values(memoInputs)) { i.value = ''; localStorage.removeItem('memo-' + i.id); }
  renderMemo();
}
for (const i of Object.values(memoInputs)) {
  i.value = localStorage.getItem('memo-' + i.id) || '';
  i.addEventListener('input', () => formatMemo(i));
}
$('memo-clear').onclick = clearMemo;

// Memo checking against the scramble (Old Pochmann, Speffz, white top green front)
const pairUp = (t) => (t.match(/.{1,2}/g) || []).join(' ') || '–';
const memoCache = new Map();
function memoCheck(s) {
  if (s.mode !== 'bld' || !s.scramble) return null;
  const k = `${s.scramble}|${s.edges}|${s.corners}`;
  if (!memoCache.has(k)) {
    try {
      const e = letters(s.edges || ''), c = letters(s.corners || '');
      const ok = Cube.memoSolves(s.scramble, 'e', e) && Cube.memoSolves(s.scramble, 'c', c);
      memoCache.set(k, { ok, e: pairUp(Cube.memo(s.scramble, 'e')), c: pairUp(Cube.memo(s.scramble, 'c')) });
    } catch { memoCache.set(k, null); } // unparseable scramble
  }
  return memoCache.get(k);
}
// The reveal button toggles, so its label follows whether the solution is what's on screen
function setRevealLabel(open) {
  $('memo-reveal').dataset.open = open ? '1' : '';
  $('memo-reveal').textContent = open ? 'Hide solution' : 'Show solution';
}
function hideMemoResult() {
  $('memo-result').hidden = true;
  setRevealLabel(false);
}
function showMemoResult(html, solution = false) {
  const el = $('memo-result');
  el.innerHTML = html;
  el.hidden = false;
  setRevealLabel(solution);
}
$('memo-verify').onclick = () => {
  const e = letters(memoInputs.edges.value), c = letters(memoInputs.corners.value);
  if (!e && !c) return showMemoResult('Type your memo first.');
  const okE = Cube.memoSolves(scramble, 'e', e), okC = Cube.memoSolves(scramble, 'c', c);
  const tag = (ok, label) => `<span class="${ok ? 'good' : 'bad'}">${label} ${ok ? 'correct' : 'wrong'}</span>`;
  showMemoResult(`${tag(okE, 'Edges')} ${tag(okC, 'Corners')}${okE && okC ? '<small>Your memo solves this scramble.</small>' : '<small>Wrong pieces or order. Try again, or show the solution.</small>'}`);
};
$('memo-reveal').onclick = () => {
  if ($('memo-reveal').dataset.open) return hideMemoResult();
  const e = Cube.memo(scramble, 'e'), c = Cube.memo(scramble, 'c');
  showMemoResult(`<span class="memo-sol e">Edges <b>${pairUp(e)}</b></span><span class="memo-sol c">Corners <b>${pairUp(c)}</b></span>
    <small>${e.length % 2 ? 'Parity needed. ' : ''}Buffers UR (U sticker) and ULB (L sticker); cycle breaks go to the lowest free letter, so yours may differ and still be right.</small>`, true);
};
$('parity-alg').innerHTML = chips(PARITY_ALG);
$('edge-alg').innerHTML = chips(EDGE_ALG);
$('corner-alg').innerHTML = chips(CORNER_ALG);

// ---------- timer ----------
// Mid-solve the timer block is pinned to the exact centre of the screen; a spacer keeps the page from reflowing
const stage = timerEl.parentElement;
const stageSpacer = document.createElement('div');
function pinTimer(on) {
  if (on === document.body.classList.contains('pinned')) return;
  if (on) {
    timerEl.scrollIntoView({ block: 'center' });
    const r = stage.getBoundingClientRect();
    stageSpacer.style.height = `${r.height}px`;
    Object.assign(stage.style, { left: `calc(50vw - ${r.width / 2}px)`, width: `${r.width}px`, top: `calc(50% - ${timerEl.offsetTop + timerEl.offsetHeight / 2}px)` });
    stage.before(stageSpacer);
  } else {
    stageSpacer.remove();
    Object.assign(stage.style, { left: '', width: '', top: '' });
  }
  document.body.classList.toggle('pinned', on);
  if (!on) timerEl.scrollIntoView({ block: 'center' });
}
// Keep the screen awake while inspecting/running (Screen Wake Lock API)
let wakeLock = null;
const needsWake = () => state === 'inspecting' || state === 'running';
async function syncWakeLock() {
  if (!('wakeLock' in navigator)) return;
  try {
    if (needsWake() && !wakeLock && document.visibilityState === 'visible') {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
      if (!needsWake()) syncWakeLock(); // state changed while awaiting
    } else if (!needsWake() && wakeLock) {
      const wl = wakeLock;
      wakeLock = null;
      await wl.release();
    }
  } catch { wakeLock = null; }
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') syncWakeLock();
});
const setState = (s) => {
  if (['holding', 'ready', 'inspecting', 'running'].includes(s)) closeViewer();
  state = s;
  syncWakeLock();
  document.body.dataset.state = s;
  if (s !== 'running') setMemoPhase(false);
  pinTimer(['holding', 'ready', 'inspecting', 'running'].includes(s));
  timerEl.className = { holding: 'holding', ready: 'ready', inspecting: 'inspecting', running: 'running' }[s] || '';
};
const useInspection = () => (mode === '333' || mode === 'wcross' || !!SIZES[mode] || !!PARTS[mode]) && $('inspection').checked;
// BLD memo phase: the memo card stays usable so letters can be written and read before executing
function setMemoPhase(on) {
  if (on) document.body.dataset.phase = 'memo';
  else if (document.body.dataset.phase) {
    delete document.body.dataset.phase;
    if (document.activeElement?.closest('#bld')) document.activeElement.blur();
  }
}
const inMemoPhase = () => document.body.dataset.phase === 'memo';
const setSplit = (t) => { $('split').textContent = t; };

function tick() {
  timerEl.textContent = fmt(performance.now() - startTime);
  raf = requestAnimationFrame(tick);
}

function tickInspection() {
  const el = (performance.now() - inspectStart) / 1000;
  if (el >= INSPECT_S + 2) { inspectPenalty = 'DNF'; timerEl.textContent = 'DNF'; }
  else if (el >= INSPECT_S) { inspectPenalty = '+2'; timerEl.textContent = '+2'; }
  else { inspectPenalty = null; timerEl.textContent = String(Math.ceil(INSPECT_S - el)); }
}

function startInspection() {
  inspectStart = performance.now();
  inspectPenalty = null;
  setState('inspecting');
  tickInspection();
  inspectTimer = setInterval(tickInspection, 100);
}

function startRun() {
  clearInterval(inspectTimer);
  if (!useInspection()) inspectPenalty = null;
  memoAt = null;
  setSplit(mode === 'bld' ? 'Memo' : '');
  startTime = performance.now();
  setState('running');
  setMemoPhase(mode === 'bld');
  raf = requestAnimationFrame(tick);
}

async function stopRun() {
  cancelAnimationFrame(raf);
  const ms = Math.round(performance.now() - startTime);
  lastStop = performance.now();
  setState('stopped');
  timerEl.textContent = fmt(ms);
  const body = { time_ms: ms, scramble, penalty: inspectPenalty, mode };
  if (isTrain()) body.case_id = trainCase;
  const ch = mode === '333' ? challenge : null;
  if (ch) { challenge = null; showBanner(); }
  if (mode === 'bld') {
    body.memo_ms = memoAt;
    body.edges = memoInputs.edges.value;
    body.corners = memoInputs.corners.value;
    setSplit(memoAt === null ? '' : `Memo ${fmt(memoAt)}, execution ${fmt(ms - memoAt)}`);
  }
  newScramble();
  // Queue first so the solve survives a failed request, a deploy or a reload
  const guest = isGuest();
  const p = guest ? { ...body, id: --guestId, created_at: Date.now() }
    : { ...body, client_id: newClientId(), created_at: Date.now(), user: $('who').textContent, pending: true };
  const prevBest = isTrain() ? null : bestSolve();
  isPb = eff(p) !== null && prevBest && eff(p) < eff(prevBest);
  if (!guest) savePending([...loadPending(), p]);
  solves.unshift(p);
  lastSolve = p;
  if (guest) { guestSolves[mode] = solves; saveGuest(); }
  render();
  if (mode === 'bld') clearMemo();
  if (p.penalty === 'DNF') timerEl.textContent = 'DNF';
  else if (p.penalty === '+2') timerEl.textContent = fmt(ms + 2000) + '+';
  setState('idle');
  if (isPb) { void timerEl.offsetWidth; timerEl.classList.add('pb'); isPb = false; }
  if (isTrain()) showTrainLast(p);
  if (ch && guest) {
    saveGuestDaily({ day: ch.code.slice(6), time_ms: ms, penalty: p.penalty });
    openDaily();
  } else if (ch) queueChallenge(ch.code, { time_ms: ms, penalty: p.penalty }, true);
  if (!guest) flushPending();
}

// ---------- offline-safe saving ----------
const PENDING_KEY = 'pending-solves';
const newClientId = () => (crypto.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`).replace(/[^A-Za-z0-9_-]/g, '');
function loadPending() { try { return JSON.parse(localStorage.getItem(PENDING_KEY)) || []; } catch { return []; } }
const savePending = (list) => localStorage.setItem(PENDING_KEY, JSON.stringify(list));
const pendingFor = (m) => loadPending().filter((p) => p.user === $('who').textContent && p.mode === m).reverse();
let flushing = false, retryT = 0, retryDelay = 2000;
async function flushPending() {
  flushChallenges();
  if (flushing || !authed()) return;
  flushing = true;
  clearTimeout(retryT);
  const me = $('who').textContent;
  try {
    for (const p of loadPending().filter((x) => x.user === me)) {
      const { pending, user, ...body } = p;
      let saved;
      try { saved = await api('POST', '/api/solves', body); }
      catch (e) {
        // A 4xx (other than auth/rate limits) will never succeed; drop it instead of retrying forever
        if (e.status >= 400 && e.status < 500 && ![401, 408, 429].includes(e.status)) {
          savePending(loadPending().filter((x) => x.client_id !== p.client_id));
          solves = solves.filter((s) => s.client_id !== p.client_id);
          render();
          alert('Could not save solve: ' + e.message);
          continue;
        }
        retryT = setTimeout(flushPending, retryDelay);
        retryDelay = Math.min(retryDelay * 2, 30000);
        return;
      }
      savePending(loadPending().filter((x) => x.client_id !== p.client_id));
      const i = solves.findIndex((s) => s.client_id === p.client_id);
      if (i >= 0) solves[i] = saved;
      else if (saved.mode === mode && !solves.some((s) => s.id === saved.id)) solves.unshift(saved); // list reloaded mid-save
      render();
    }
    retryDelay = 2000;
  } finally { flushing = false; }
}
window.addEventListener('online', () => { retryDelay = 2000; flushPending(); refreshDaily(); });

// Challenge results queue the same way, so a daily attempt survives going offline
const CH_KEY = 'pending-challenges';
let chOpenAfter = null, chFlushing = false;
function loadChQueue() { try { return JSON.parse(localStorage.getItem(CH_KEY)) || []; } catch { return []; } }
const saveChQueue = (list) => localStorage.setItem(CH_KEY, JSON.stringify(list));
// Guest runs move into the save queues of the account that just logged in or signed up
function adoptGuestRuns(username) {
  const queued = [];
  for (const [m, list] of Object.entries(guestSolves)) {
    for (const { id, ...s } of list.slice().reverse()) queued.push({ ...s, mode: m, client_id: newClientId(), user: username, pending: true });
  }
  for (const k of Object.keys(guestSolves)) delete guestSolves[k];
  localStorage.removeItem(GUEST_KEY);
  if (queued.length) savePending([...loadPending(), ...queued]);
  let daily = false;
  try {
    const g = JSON.parse(localStorage.getItem(GUEST_DAILY));
    if (g) {
      saveChQueue([...loadChQueue(), { code: `daily-${g.day}`, time_ms: g.time_ms, penalty: g.penalty, user: username, quiet: true }]);
      daily = true;
    }
  } catch { /* nothing to carry over */ }
  localStorage.removeItem(GUEST_DAILY);
  if (!queued.length && !daily) return '';
  const parts = [queued.length && `${queued.length} solve${queued.length === 1 ? '' : 's'}`, daily && 'your daily scramble result'].filter(Boolean);
  return `Saved ${parts.join(' and ')} from before you logged in.`;
}
let toastT = 0;
function toast(msg) {
  let el = $('toast');
  if (!el) { el = document.createElement('div'); el.id = 'toast'; el.className = 'toast'; el.setAttribute('role', 'status'); document.body.append(el); }
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastT);
  toastT = setTimeout(() => el.classList.remove('show'), 4500);
}
function queueChallenge(code, body, open) {
  saveChQueue([...loadChQueue(), { code, ...body, user: $('who').textContent }]);
  if (open) chOpenAfter = code;
}
async function flushChallenges() {
  if (chFlushing || !authed()) return;
  chFlushing = true;
  const me = $('who').textContent;
  try {
    for (const x of loadChQueue().filter((c) => c.user === me)) {
      let view;
      try { view = await api('POST', `/api/challenges/${x.code}/result`, { time_ms: x.time_ms, penalty: x.penalty }); }
      catch (e) {
        if (!(e.status >= 400 && e.status < 500 && ![401, 408, 429].includes(e.status))) return; // retried with the solve queue
        // Guest dailies carried over at login are dropped quietly if the account already played it
        if (!x.quiet) alert(`Could not submit to the ${x.code.startsWith('daily-') ? 'daily scramble' : 'race'}: ${e.message}`);
      }
      saveChQueue(loadChQueue().filter((c) => !(c.code === x.code && c.user === me)));
      if (view?.kind === 'daily') updateDaily(view);
      if (view && chOpenAfter === x.code) { chOpenAfter = null; openChallenge(view); }
    }
  } finally { chFlushing = false; }
}

// Press: begin hold, split memo (BLD), or stop a running timer.
function press() {
  if (state === 'running') {
    if (performance.now() - splitAt < BOUNCE_MS) return;
    if (mode === 'bld' && memoAt === null) {
      memoAt = Math.round(performance.now() - startTime);
      splitAt = performance.now();
      setSplit(`Memo ${fmt(memoAt)}`);
      setMemoPhase(false);
      return;
    }
    stopRun();
    return;
  }
  if (performance.now() - lastStop < BOUNCE_MS) return; // swallow stop-press bounce
  if (state === 'idle' || state === 'inspecting') {
    const prev = state;
    setState('holding');
    timerEl.dataset.prev = prev;
    holdTimer = setTimeout(() => { if (state === 'holding') setState('ready'); }, HOLD_MS);
  }
}
// Release: start if ready; otherwise cancel the hold.
function release() {
  if (state === 'ready') {
    clearTimeout(holdTimer);
    startRun();
  } else if (state === 'holding') {
    clearTimeout(holdTimer);
    if (timerEl.dataset.prev === 'inspecting') { setState('inspecting'); }
    else if (useInspection()) { startInspection(); }
    else setState('idle');
  }
}

const typing = () => document.activeElement?.tagName === 'INPUT' && ['text', 'password'].includes(document.activeElement.type);
const authed = () => document.body.dataset.auth === 'in';
// Timer only listens on the timer tabs with no dialog open
const PAGES = ['board', 'notation'];
const timerActive = () => (authed() || isGuest()) && !PAGES.includes(document.body.dataset.mode) && !learning() && !document.querySelector('dialog[open]');
document.addEventListener('keydown', (e) => {
  if (mvSrc && state === 'idle' && !typing() && !document.querySelector('dialog[open]')) {
    const act = { ArrowLeft: 'prev', ArrowRight: 'next', Home: 'first', End: 'last', Escape: 'close' }[e.key];
    if (act) { e.preventDefault(); stepViewer(act); return; }
    if (e.key === 'Enter' && e.target.closest?.('.moves > span')) { e.preventDefault(); e.target.click(); return; }
  }
  if (!timerActive()) return;
  // Auto-repeat while holding space would otherwise scroll the page
  if (e.repeat) { if (e.code === 'Space' && !typing()) e.preventDefault(); return; }
  // Typing memo letters: keys go to the input, Enter ends the memo
  if (state === 'running' && inMemoPhase() && typing()) {
    if (e.key === 'Enter') { e.preventDefault(); press(); }
    return;
  }
  if (state === 'running') { e.preventDefault(); press(); return; }
  if (typing()) { if (e.key === 'Escape' || e.key === 'Enter') document.activeElement.blur(); return; }
  if (['BUTTON', 'INPUT'].includes(document.activeElement?.tagName) && e.code === 'Space' && state === 'idle') {
    document.activeElement.blur();
  }
  if (e.code === 'Space') { e.preventDefault(); press(); }
  else if (e.code === 'Escape' && state === 'inspecting') { clearInterval(inspectTimer); setState('idle'); resetTimer(); }
});
document.addEventListener('keyup', (e) => {
  if (e.code === 'Space' && timerActive() && !typing()) { e.preventDefault(); release(); }
});

// Touch: whole timer area; any touch stops a running timer.
timerEl.addEventListener('touchstart', (e) => { if (timerActive()) { e.preventDefault(); press(); } }, { passive: false });
timerEl.addEventListener('touchend', (e) => { e.preventDefault(); release(); }, { passive: false });
document.addEventListener('touchstart', (e) => {
  if (inMemoPhase() && e.target.closest('#bld .memo')) return;
  if (state === 'running') { e.preventDefault(); press(); }
}, { passive: false });

// ---------- tabs ----------
function setMode(m) {
  if (state !== 'idle' && state !== 'stopped') return;
  if (m === 'board') { showBoard(); return; }
  if (m === 'notation') { showNotation(); return; }
  if (m === 'train') m = trainSet;
  if (m !== '333' && challenge) { challenge = null; showBanner(); }
  mode = m;
  const tab = isTrain() ? 'train' : (m in SIZE_TAB_HASH || m in PARTS ? '333' : m);
  document.body.dataset.mode = m;
  syncDisguise();
  const sizeSel = $('size-select');
  if (sizeSel && (/^[2-7]{3}$/.test(m) || m in PARTS)) sizeSel.value = m;
  document.querySelectorAll('.tabs button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.mode === tab)));
  history.replaceState(null, '', { bld: '#bld', train: '#train', ...SIZE_TAB_HASH, ...PART_TAB_HASH }[m in SIZE_TAB_HASH || m in PARTS ? m : tab] || location.pathname);
  timerEl.textContent = '0.00';
  setSplit('');
  $('train-last').hidden = true;
  syncLearn();
  learnV++;
  solves = [];
  lastSolve = null;
  solveLimit = SOLVE_PAGE;
  render();
  newScramble();
  if (authed()) $('list').innerHTML = ''; // no empty state while loading
  if (authed()) load().catch((e) => { $('list').innerHTML = UI.empty(`Failed to load: ${esc(e.message)}`); });
  else { solves = guestSolves[m] || []; render(); }
}
document.querySelectorAll('.tabs button').forEach((b) => { b.onclick = () => setMode(b.dataset.mode); });
if (/^[2-7]{3}$/.test(mode) || mode in PARTS) $('size-select').value = mode;
$('size-select').onchange = (e) => {
  const prev = mode;
  setMode(e.target.value);
  if (mode !== e.target.value) e.target.value = prev; // blocked while timing
  e.target.blur();
};
const modeFromHash = () => ({ '#bld': 'bld', '#leaderboard': 'board', '#notation': 'notation', '#train': 'train', ...SIZE_HASH, ...PART_HASH })[location.hash] || '333';
window.addEventListener('hashchange', () => {
  if (applyRaceLink() || applyDailyLink()) return;
  setMode(modeFromHash());
});

// ---------- settings / init ----------
$('inspection').checked = localStorage.getItem('inspection') === '1';
$('inspection').onchange = (e) => localStorage.setItem('inspection', e.target.checked ? '1' : '0');

// ---------- accounts ----------
let authMode = 'login';
function setAuthMode(m) {
  authMode = m;
  $('auth').dataset.mode = m;
  document.querySelectorAll('[data-auth-mode]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.authMode === m)));
  $('auth-submit').textContent = { login: 'Log in', register: 'Create account', reset: 'Reset password' }[m];
  $('auth-pass').autocomplete = m === 'login' ? 'current-password' : 'new-password';
  $('auth-pass-label').textContent = m === 'reset' ? 'New password' : 'Password';
  $('auth-forgot').textContent = m === 'reset' ? 'Back to log in' : 'Forgot password?';
  $('auth-error').textContent = '';
}
$('auth-forgot').onclick = () => setAuthMode(authMode === 'reset' ? 'login' : 'reset');
let meUser = null;
// Use the app without an account; solves stay in memory only
function goGuest() {
  meUser = null;
  localStorage.removeItem('me');
  $('who').textContent = '';
  document.body.dataset.auth = 'guest';
  setMode(PAGES.includes(modeFromHash()) ? modeFromHash() : mode);
  refreshDaily();
  applyDailyLink();
}
// Login form; reason explains why (e.g. a race link needs an account)
function showLogin(authView = 'login', reason = '') {
  if (state !== 'idle' && state !== 'stopped') return;
  if (document.body.dataset.auth === 'in') { localStorage.removeItem('me'); solves = []; }
  setAuthMode(authView);
  $('auth-reason').textContent = reason;
  $('auth-reason').hidden = !reason;
  document.body.dataset.auth = 'out';
  window.scrollTo(0, 0);
  setTimeout(() => $('auth-user').focus(), 50);
}
const showAuth = () => showLogin('login', 'Your login expired. Log in again to keep saving solves.');
$('auth-guest').onclick = () => { sessionStorage.removeItem('race-link'); sessionStorage.removeItem('daily-link'); goGuest(); };
$('login-btn').onclick = () => showLogin();
document.addEventListener('click', (e) => { const b = e.target.closest('[data-login]'); if (b) showLogin(b.dataset.login); });
function signedIn(user) {
  meUser = user;
  localStorage.setItem('me', JSON.stringify(user));
  document.body.dataset.auth = 'in';
  $('who').textContent = user.username;
  UI.setAvatar($('user-btn'), user.username);
  $('auth-pass').value = '';
  $('auth-code').value = '';
  setMode(PAGES.includes(modeFromHash()) ? modeFromHash() : mode);
  flushPending();
  refreshDaily();
  applyRaceLink();
  applyDailyLink();
}
document.querySelectorAll('[data-auth-mode]').forEach((b) => { b.onclick = () => setAuthMode(b.dataset.authMode); });
$('auth-form').onsubmit = async (e) => {
  e.preventDefault();
  const btn = $('auth-submit');
  btn.disabled = true;
  $('auth-error').textContent = '';
  try {
    const body = { username: $('auth-user').value.trim(), password: $('auth-pass').value };
    if (authMode === 'reset') body.code = $('auth-code').value.trim();
    const { user } = await api('POST', `/api/${authMode}`, body);
    const wasReset = authMode === 'reset';
    setAuthMode('login');
    const adopted = adoptGuestRuns(user.username);
    signedIn(user);
    if (adopted) toast(adopted);
    if (wasReset) openAccount('Password reset. That recovery code is used up, so create a new one.');
  } catch (err) { $('auth-error').textContent = err.message; }
  btn.disabled = false;
};
// Header menus: each .menu-wrap holds a button followed by its .menu
function toggleMenu(open, wrap = null) {
  for (const w of document.querySelectorAll('.menu-wrap')) {
    const on = open && w === wrap;
    w.querySelector('.menu').classList.toggle('open', on);
    w.firstElementChild.setAttribute('aria-expanded', String(on));
  }
}
for (const w of document.querySelectorAll('.menu-wrap')) {
  w.firstElementChild.onclick = () => toggleMenu(!w.querySelector('.menu').classList.contains('open'), w);
}
document.addEventListener('click', (e) => { if (!e.target.closest('.menu-wrap')) toggleMenu(false); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') toggleMenu(false); });

// ---------- theme (applyTheme is in index.html, so it runs before the first paint) ----------
function syncTheme() {
  const theme = document.documentElement.dataset.theme || 'system';
  $('theme-btn').innerHTML = UI.icon(theme);
  document.querySelectorAll('[data-theme-pick]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.themePick === theme)));
}
document.querySelectorAll('[data-theme-pick]').forEach((b) => {
  b.insertAdjacentHTML('afterbegin', UI.icon(b.dataset.themePick));
  b.onclick = () => {
    if (b.dataset.themePick === 'system') localStorage.removeItem('theme'); else localStorage.setItem('theme', b.dataset.themePick);
    applyTheme(b.dataset.themePick);
    syncTheme();
    toggleMenu(false);
    $('theme-btn').blur();
  };
});
syncTheme();
$('logout').onclick = async () => {
  toggleMenu(false);
  await api('POST', '/api/logout').catch(() => {});
  clearMemo(); // memo notes are per device; don't leave them for the next person
  for (const k of Object.keys(localStorage)) if (k.startsWith('solves:')) localStorage.removeItem(k);
  goGuest();
};

// ---------- password & recovery ----------
function openAccount(note) {
  toggleMenu(false);
  for (const id of ['pw-current', 'pw-new', 'rc-current']) $(id).value = '';
  $('pw-msg').textContent = '';
  $('pw-msg').className = 'auth-error';
  $('rc-msg').textContent = note || '';
  $('rc-msg').className = note ? 'auth-ok' : 'auth-error';
  $('rc-code').hidden = true;
  $('rc-status').textContent = meUser?.hasRecovery
    ? 'You have a recovery code. Making a new one replaces it.'
    : 'With a recovery code you can reset a forgotten password yourself. Store it somewhere safe; it works once.';
  $('rc-submit').textContent = meUser?.hasRecovery ? 'Replace recovery code' : 'Create recovery code';
  $('account-dialog').showModal();
}
$('account-open').onclick = () => openAccount();
$('account-close').onclick = () => $('account-dialog').close();
$('account-dialog').addEventListener('click', (e) => { if (e.target === $('account-dialog')) $('account-dialog').close(); });
$('pw-form').onsubmit = async (e) => {
  e.preventDefault();
  const msg = $('pw-msg');
  try {
    await api('POST', '/api/password', { current: $('pw-current').value, password: $('pw-new').value });
    $('pw-current').value = $('pw-new').value = '';
    msg.className = 'auth-ok';
    msg.textContent = 'Password changed. Other devices are logged out.';
  } catch (err) { msg.className = 'auth-error'; msg.textContent = err.message; }
};
$('rc-form').onsubmit = async (e) => {
  e.preventDefault();
  const msg = $('rc-msg');
  msg.textContent = '';
  try {
    const { code } = await api('POST', '/api/recovery', { current: $('rc-current').value });
    $('rc-current').value = '';
    meUser = { ...meUser, hasRecovery: true };
    localStorage.setItem('me', JSON.stringify(meUser));
    const box = $('rc-code');
    box.innerHTML = `<code>${esc(code)}</code><button type="button">Copy</button>`;
    box.hidden = false;
    box.querySelector('button').onclick = (ev) => navigator.clipboard?.writeText(code).then(() => { ev.target.textContent = 'Copied!'; }).catch(() => {});
    msg.className = 'auth-ok';
    msg.textContent = 'Save this now. It is only shown once.';
    $('rc-submit').textContent = 'Replace recovery code';
  } catch (err) { msg.className = 'auth-error'; msg.textContent = err.message; }
};

// ---------- daily scramble & races ----------
let chView = null, chPoll = 0;
const raceUrl = (code) => `${location.origin}/#race=${code}`;
const resultMs = (r) => (r.penalty === 'DNF' ? null : r.time_ms + (r.penalty === '+2' ? 2000 : 0));
// Finished first (fastest on top, DNFs after), then people still solving
function rankResults(results) {
  return results.slice().sort((a, b) => (b.done - a.done) || ((resultMs(a) ?? 1e12) - (resultMs(b) ?? 1e12)));
}
function showBanner() {
  $('ch-banner').hidden = !challenge;
  $('challenges').hidden = !!challenge;
  document.body.classList.toggle('challenge-active', !!challenge);
  if (challenge) $('ch-banner-text').innerHTML = `<b>${challenge.kind === 'daily' ? 'Daily scramble' : 'Race'}</b> You get one attempt.`;
}
function startChallenge(v) {
  $('challenge-dialog').close();
  challenge = { kind: v.kind, code: v.code, scramble: v.scramble };
  if (mode !== '333') setMode('333');
  newScramble();
  showBanner();
  resetTimer();
  timerEl.focus();
}
$('ch-cancel').onclick = () => { challenge = null; showBanner(); newScramble(); };

$('new-scramble').onclick = (e) => {
  if (state !== 'idle' && state !== 'stopped') return;
  if (challenge) return; // a daily/race scramble is fixed
  newScramble();
  e.currentTarget.blur();
};

// Guest daily attempts live in localStorage only: one per day, never sent to the server
const GUEST_DAILY = 'guest-daily';
function guestDaily(day) {
  try { const g = JSON.parse(localStorage.getItem(GUEST_DAILY)); return g && g.day === day ? g : null; } catch { return null; }
}
const saveGuestDaily = (g) => localStorage.setItem(GUEST_DAILY, JSON.stringify(g));
// Today's daily; for guests with a local attempt, reveal times and add their row
async function fetchDaily() {
  let v = await api('GET', '/api/daily');
  if (!isGuest()) return v;
  const g = guestDaily(v.day);
  if (!g) return v;
  v = await api('GET', '/api/daily?done=1');
  return { ...v, done: true, results: [...v.results, { username: 'You', me: true, guest: true, done: true, time_ms: g.time_ms, penalty: g.penalty }] };
}
function updateDaily(v) {
  const done = v.results.filter((r) => r.done), mine = v.results.find((r) => r.me && r.done);
  const rank = mine ? rankResults(v.results).indexOf(v.results.find((r) => r.me)) + 1 : 0;
  $('daily-sub').textContent = mine
    ? `You did ${fmtSolve(mine)}, #${rank} of ${done.length}`
    : done.length ? `${done.length} played today` : 'Same scramble for everyone today';
}
async function refreshDaily() {
  try { updateDaily(await fetchDaily()); } catch { /* offline */ }
}

function renderChallenge() {
  const v = chView, me = $('who').textContent;
  const daily = v.kind === 'daily', allDone = v.results.length > 1 && v.results.every((r) => r.done);
  $('ch-title').textContent = daily ? 'Daily scramble' : `Race${v.created_by ? ` by ${v.created_by}` : ''}`;
  $('ch-sub').textContent = daily
    ? `${new Date(v.day + 'T12:00').toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })}${v.done ? '' : ". One attempt each. Times show once you've done yours."}${isGuest() ? " Log in to save your result." : ''}`
    : v.done ? (allDone ? 'Everyone finished.' : 'Waiting for the others. This updates by itself.') : 'Solve it, then see how everyone did.';
  $('ch-share').hidden = daily;
  $('ch-link').textContent = raceUrl(v.code);
  $('ch-start').hidden = v.done;
  $('ch-start').textContent = daily ? 'Start my attempt' : 'Start solve';
  $('ch-share-daily').hidden = !daily;
  $('ch-share-daily').textContent = v.done ? 'Share my result' : 'Share with friends';
  const ranked = rankResults(v.results);
  const winner = !daily && allDone && resultMs(ranked[0]) !== null ? ranked[0] : null;
  $('ch-results').innerHTML = ranked.length ? ranked.map((r, i) => {
    const val = r.time_ms !== null ? fmtSolve(r) : r.done ? 'finished' : 'solving…';
    const pen = r.me && r.done ? ['+2', 'DNF'].map((p) => `<button type="button" data-pen="${p}" aria-pressed="${r.penalty === p}">${p}</button>`).join('') : '';
    const place = r.done && r.time_ms !== null ? i + 1 : '–';
    return `<li>${UI.row({
      lead: place, title: UI.avatar(esc(r.username)) + `<span>${esc(r.username)}${r.username === me ? ' (you)' : ''}</span>` + (r === winner ? UI.badge('Winner', 'pb') : ''),
      end: `${pen}<b class="row-value ${r.time_ms === null ? 'wait' : ''}">${val}</b>`,
    })}</li>`;
  }).join('') : UI.empty('Nobody has done this one yet');
}
async function openChallenge(v) {
  chView = v;
  $('ch-error').textContent = '';
  renderChallenge();
  if (!$('challenge-dialog').open) $('challenge-dialog').showModal();
  clearInterval(chPoll);
  chPoll = setInterval(async () => {
    if (!$('challenge-dialog').open) { clearInterval(chPoll); return; }
    try { chView = isGuest() ? await fetchDaily() : await api('GET', `/api/challenges/${chView.code}`); renderChallenge(); } catch { /* keep last view */ }
  }, 4000);
}
$('ch-close').onclick = () => $('challenge-dialog').close();
$('challenge-dialog').addEventListener('click', (e) => { if (e.target === $('challenge-dialog')) $('challenge-dialog').close(); });
$('challenge-dialog').addEventListener('close', () => clearInterval(chPoll));
$('ch-start').onclick = () => startChallenge(chView);
$('ch-copy').onclick = async () => {
  const url = raceUrl(chView.code);
  try {
    if (canShare()) await navigator.share({ title: 'Cube Timer race', text: 'Race me on this scramble', url });
    else { await navigator.clipboard.writeText(url); $('ch-copy').textContent = 'Copied!'; setTimeout(() => { $('ch-copy').textContent = 'Copy'; }, 1500); }
  } catch { /* share sheet dismissed */ }
};
$('ch-results').onclick = async (e) => {
  const b = e.target.closest('[data-pen]');
  if (!b) return;
  const mine = chView.results.find((r) => r.me);
  const penalty = mine.penalty === b.dataset.pen ? null : b.dataset.pen;
  if (mine.guest) {
    saveGuestDaily({ ...guestDaily(chView.day), penalty });
    mine.penalty = penalty;
    renderChallenge();
    updateDaily(chView);
    return;
  }
  try {
    chView = await api('PATCH', `/api/challenges/${chView.code}/result`, { penalty });
    renderChallenge();
    if (chView.kind === 'daily') updateDaily(chView);
  } catch (err) { $('ch-error').textContent = err.message; }
};

async function openDaily() {
  try {
    const v = await fetchDaily();
    updateDaily(v);
    openChallenge(v);
  } catch (e) { alert(e.message); }
}
$('daily-btn').onclick = openDaily;
// Wordle-style share: your time and rank once done, otherwise an invite to play
function dailyShareText(v) {
  const day = new Date(v.day + 'T12:00').toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
  const mine = v.results.find((r) => r.me && r.done);
  if (!mine) return `Today's Cube Timer daily scramble (${day}): one attempt, same scramble for everyone. Join me!`;
  const done = v.results.filter((r) => r.done).length;
  const rank = rankResults(v.results).indexOf(mine) + 1;
  const time = mine.penalty === 'DNF' ? 'DNF 😬' : `⏱ ${fmtSolve(mine)}`;
  return `Cube Timer daily · ${day}\n${time}${mine.penalty === 'DNF' ? '' : ` · #${rank} of ${done}${rank === 1 ? ' 🏆' : ''}`}\nCan you beat it?`;
}
$('ch-share-daily').onclick = async () => {
  const btn = $('ch-share-daily'), text = dailyShareText(chView), url = `${location.origin}/#daily`;
  try {
    if (canShare()) await navigator.share({ title: 'Cube Timer daily scramble', text, url });
    else {
      await navigator.clipboard.writeText(`${text}\n${url}`);
      const label = btn.textContent;
      btn.textContent = 'Copied!';
      setTimeout(() => { btn.textContent = label; }, 1500);
    }
  } catch { /* share sheet dismissed */ }
};
// #daily links open today's daily, after logging in if needed
function applyDailyLink() {
  const linked = location.hash === '#daily' || sessionStorage.getItem('daily-link');
  if (!linked) return false;
  if (location.hash === '#daily') history.replaceState(null, '', location.pathname);
  if (document.body.dataset.auth === 'pending') { sessionStorage.setItem('daily-link', '1'); return true; } // wait for /api/me
  sessionStorage.removeItem('daily-link');
  if (mode !== '333') setMode('333');
  openDaily();
  return true;
}
async function loadRaces() {
  const ul = $('race-list');
  try {
    const list = await api('GET', '/api/races');
    if (!list.length) { ul.innerHTML = UI.empty('No races yet. Start one and send the link to a friend.'); return; }
    ul.innerHTML = list.map((r) => {
      const mine = r.created_by === $('who').textContent;
      return `<li>${UI.row({
        attrs: `data-code="${esc(r.code)}"`, title: (mine ? 'Your race' : `${esc(r.created_by || '?')}'s race`) + (r.done ? '' : UI.badge('Your turn', 'pb')),
        sub: plain(`${r.finished} of ${r.players} finished`), end: `<span class="row-note">${fmtDate(r.created_at)}</span>`,
      })}</li>`;
    }).join('');
  } catch (e) { $('race-error').textContent = e.message; }
}
$('race-btn').onclick = () => {
  if (isGuest()) return showLogin('login', 'Log in or sign up to race your friends.');
  $('race-error').textContent = '';
  $('race-dialog').showModal();
  loadRaces();
};
$('race-close').onclick = () => $('race-dialog').close();
$('race-dialog').addEventListener('click', (e) => { if (e.target === $('race-dialog')) $('race-dialog').close(); });
$('race-create').onclick = async () => {
  try { const v = await api('POST', '/api/races'); $('race-dialog').close(); openChallenge(v); }
  catch (e) { $('race-error').textContent = e.message; }
};
$('race-list').onclick = async (e) => {
  const b = e.target.closest('[data-code]');
  if (!b) return;
  try { const v = await api('GET', `/api/challenges/${b.dataset.code}`); $('race-dialog').close(); openChallenge(v); }
  catch (err) { $('race-error').textContent = err.message; }
};
// Race links (#race=CODE) join the race, after logging in if needed
function applyRaceLink() {
  const code = (location.hash.match(/^#race=([A-Za-z0-9_-]{6,32})$/) || [])[1] || sessionStorage.getItem('race-link');
  if (!code) return false;
  if (location.hash.startsWith('#race=')) history.replaceState(null, '', location.pathname);
  if (!authed()) {
    sessionStorage.setItem('race-link', code);
    if (isGuest()) showLogin('login', "You've been challenged to a race! Log in or sign up to join.");
    return true;
  }
  sessionStorage.removeItem('race-link');
  api('POST', `/api/challenges/${code}/join`).then(openChallenge).catch((e) => alert(e.message));
  return true;
}

// ---------- leaderboard & profiles ----------
const CATS = {
  333: [['single', 'Single'], ['ao5', 'ao5'], ['ao12', 'ao12']],
  cross: [['single', 'Single'], ['ao5', 'ao5'], ['ao12', 'ao12']],
  f2l: [['single', 'Single'], ['ao5', 'ao5'], ['ao12', 'ao12']],
  ollstep: [['single', 'Single'], ['ao5', 'ao5'], ['ao12', 'ao12']],
  bld: [['single', 'Single'], ['mo3', 'mo3'], ['success', 'Success rate']],
};
let boardEvent = '333';
let boardCat = 'single';
let boardRows = [];
const segSelect = (id, attr, val) => document.querySelectorAll(`#${id} button`).forEach((b) => b.setAttribute('aria-selected', String(b.dataset[attr] === val)));

// Notation page: a cube with an arrow for every move the 3×3 model can draw
const NOTATION = [
  ['Faces', [['U', 'Top'], ['F', 'Front'], ['R', 'Right'], ['D', 'Bottom'], ['B', 'Back'], ['L', 'Left']]],
  ['Direction', [['R', 'Clockwise'], ["R'", 'Counter-clockwise'], ['R2', 'Half turn']]],
  ['Two layers', [['Rw', 'Right two layers, also written r'], ['Uw', 'Top two layers'], ['Fw', 'Front two layers']]],
  ['Middle layers', [['M', 'Turns like L'], ['E', 'Turns like D'], ['S', 'Turns like F']]],
  ['Whole cube', [['x', 'Turns like R'], ['y', 'Turns like U'], ['z', 'Turns like F']]],
];
function renderNotation() {
  const tile = ([m, text]) => `<li>${Cube.cubeSvg(Cube.solved(), { size: 104, move: m, back: 'DBL'.includes(m) })}<b class="move" data-f="${faceOf(m)}">${m}</b><span>${text}</span></li>`;
  $('notation-groups').innerHTML = NOTATION.map(([name, moves]) => `<section class="group card"><h2>${name}</h2><ul class="move-grid">${moves.map(tile).join('')}</ul></section>`).join('')
    + '<section class="group card"><h2>Bigger cubes</h2><p><b>3Rw</b> turns the right three layers. <b>2R</b> turns only the second layer from the right.</p></section>';
}
function showNotation() {
  if (!$('notation-groups').children.length) renderNotation();
  document.body.dataset.mode = 'notation';
  document.querySelectorAll('.tabs button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.mode === 'notation')));
  history.replaceState(null, '', '#notation');
}

function showBoard() {
  document.body.dataset.mode = 'board';
  document.querySelectorAll('.tabs button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.mode === 'board')));
  history.replaceState(null, '', '#leaderboard');
  loadBoard();
}
async function loadBoard() {
  const ev = boardEvent;
  segSelect('board-event', 'event', ev);
  $('board-cat').innerHTML = CATS[ev].map(([k, label]) => `<button type="button" data-cat="${k}" aria-selected="${k === boardCat}">${label}</button>`).join('');
  try {
    const { users } = await api('GET', `/api/leaderboard?mode=${ev}`);
    if (ev !== boardEvent) return;
    boardRows = users;
    renderBoard();
  } catch (e) { $('board-list').innerHTML = UI.empty(`Failed to load: ${esc(e.message)}`); }
}
function renderBoard() {
  const cat = boardCat;
  let rows;
  if (cat === 'success') {
    rows = boardRows.filter((u) => u.solves).map((u) => ({ ...u, rate: u.successes / u.solves }))
      .sort((a, b) => b.rate - a.rate || b.successes - a.successes);
  } else {
    rows = boardRows.filter((u) => u[cat] != null).sort((a, b) => a[cat] - b[cat]);
  }
  const ol = $('board-list');
  if (!rows.length) { ol.innerHTML = UI.empty('Nobody has a result here yet.'); return; }
  const me = $('who').textContent;
  ol.innerHTML = rows.map((u, i) => {
    const value = cat === 'success' ? `${Math.round(u.rate * 100)}%` : fmt(u[cat]);
    const extra = cat === 'success' ? `${u.successes}/${u.solves} solved` : `${u.solves} solve${u.solves === 1 ? '' : 's'}`;
    return `<li>${UI.row({
      lead: i + 1, attrs: `data-user="${esc(u.username)}"`, title: UI.avatar(esc(u.username)) + `<span>${esc(u.username)}${u.username === me ? ' (you)' : ''}</span>`,
      end: `<span class="row-note">${extra}</span><b class="row-value">${value}</b>`,
    })}</li>`;
  }).join('');
}
$('board-event').onclick = (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  boardEvent = b.dataset.event;
  boardCat = 'single';
  loadBoard();
};
$('board-cat').onclick = (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  boardCat = b.dataset.cat;
  document.querySelectorAll('#board-cat button').forEach((x) => x.setAttribute('aria-selected', String(x === b)));
  renderBoard();
};
$('board-list').onclick = (e) => { const b = e.target.closest('[data-user]'); if (b) openProfile(b.dataset.user, boardEvent); };

let profileUser = '';
async function openProfile(username, ev) {
  profileUser = username;
  $('profile-user').textContent = username;
  UI.setAvatar($('profile-avatar'), username);
  if (!$('profile-dialog').open) $('profile-dialog').showModal();
  segSelect('profile-event', 'event', ev);
  $('profile-list').innerHTML = '';
  $('profile-stats').innerHTML = '';
  renderInsights($('profile-insights'), [], ev);
  try {
    const data = await api('GET', `/api/users/${encodeURIComponent(username)}/solves?mode=${ev}`);
    if (profileUser !== username) return;
    $('profile-stats').innerHTML = data.solves.length ? statsHtml(data.solves, ev) : '';
    renderInsights($('profile-insights'), data.solves, ev);
    const ul = $('profile-list');
    if (!data.solves.length) { ul.innerHTML = UI.empty('No solves yet'); return; }
    const pb = bestSolve(data.solves);
    ul.innerHTML = data.solves.map((s, i) => `<li title="${esc(s.scramble)}">${solveRow(s, data.solves.length - i, s === pb, {
      sub: memoDetail(s), end: `<span class="row-note">${new Date(s.created_at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}</span>`,
    })}</li>`).join('');
  } catch (e) { $('profile-list').innerHTML = UI.empty(`${esc(e.message)}`); }
}
$('profile-event').onclick = (e) => { const b = e.target.closest('button'); if (b) openProfile(profileUser, b.dataset.event); };
$('profile-close').onclick = () => $('profile-dialog').close();
$('profile-dialog').addEventListener('click', (e) => { if (e.target === $('profile-dialog')) $('profile-dialog').close(); });

renderMemo();
setAuthMode('login');
applyRaceLink();
applyDailyLink();
api('GET', '/api/me').then(({ user }) => signedIn(user)).catch((e) => {
  // Offline or server restarting: keep working with the last known account; solves queue until it's back
  let cached = null;
  try { cached = JSON.parse(localStorage.getItem('me')); } catch { /* none */ }
  if (cached && e.status !== 401) signedIn(cached);
  else { goGuest(); applyRaceLink(); }
});
if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
}
// The native share sheet is only pleasant on touch devices; on desktop (e.g. Windows 11) it opens a clunky window, so copy to the clipboard instead.
function canShare() {
  return !!navigator.share && (navigator.userAgentData?.mobile ?? /Android|iPhone|iPad|iPod/i.test(navigator.userAgent));
}
