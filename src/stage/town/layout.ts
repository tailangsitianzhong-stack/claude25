/**
 * 潮見ステージの設計データ (単位 m, x=東, z=南。北が上)。範囲 x:-2500..2500, z:-2000..2000
 * 設計案ページ (潮見ステージ 設計案) と同じ線形。峠の降り区間は探索で求めた結果を固定値にしている。
 * 道路の縦断 (標高) はここで決め、地形はあとで道路に合わせて整形する (terrain.ts)。
 */
import { catmull, clamp, cumLength, movingAverage, mulberry32, primLength, sstep, turtle, type P2, type Prim } from '../geom';
import type { RoadType } from '../scale';

export const BOUNDS = { x0: -2500, x1: 2500, z0: -2000, z1: 2000 };

const gauss = (x: number, c: number, s: number) => Math.exp(-((x - c) * (x - c)) / (2 * s * s));
function hash(ix: number, iz: number) {
  let h = (Math.imul(ix, 374761393) + Math.imul(iz, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}
function vnoise(x: number, z: number) {
  const ix = Math.floor(x), iz = Math.floor(z), fx = x - ix, fz = z - iz, u = fx * fx * (3 - 2 * fx), v = fz * fz * (3 - 2 * fz);
  const a = hash(ix, iz), b = hash(ix + 1, iz), c = hash(ix, iz + 1), d = hash(ix + 1, iz + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
function fbm(x: number, z: number) { let s = 0, a = 0.5, f = 1; for (let i = 0; i < 4; i++) { s += a * vnoise(x * f, z * f); f *= 2; a *= 0.5; } return s; }

/** 海岸線: 海は z < coastZ(x)。北西に岬、北東に湾 (港) */
export const coastZ = (x: number) => -1160 + 60 * Math.sin(x / 360 + 0.6) + 30 * Math.sin(x / 130 + 2) - 430 * gauss(x, -1800, 300) + 300 * gauss(x, 1500, 280) - 100 * gauss(x, 2350, 220);
const bump = (x: number, z: number, cx: number, cz: number, rx: number, rz: number, p: number) => p * Math.exp(-Math.pow(((x - cx) / rx) ** 2 + ((z - cz) / rz) ** 2, 1.15));

/** 整形前の自然な地形 (海は負) */
export function naturalHeight(x: number, z: number) {
  return terrainHeight(x, z, 880, 120, 16) + edgeMountains(x, z);
}

/** 地図の南西・南東の端の山 (湾岸高速がトンネルで抜ける) */
export function edgeMountains(x: number, z: number) {
  return bump(x, z, -2560, 1330, 480, 520, 130) + bump(x, z, 2560, 1300, 470, 500, 120);
}

/**
 * 街路の高さ (造成後の街): 神社の丘はなだらかに均し (σ 120→156 m)、盆地は街の端 (|x| ≤ 960) まで平ら。
 * 1つの面から取るので、街路どうしの交差点で高さが必ず一致する
 */
export function townGrade(x: number, z: number) {
  return terrainHeight(x, z, 960, 156, 16 * (120 * 120) / (156 * 156));
}

function terrainHeight(x: number, z: number, flatTo: number, hillR: number, hillH: number) {
  const d = z - coastZ(x);
  if (d < 0) return -Math.min(45, -d * 0.09);
  let h = Math.min(18, d * 0.03);
  const far = sstep(flatTo, 1250, Math.abs(x));                    // 街の盆地は平ら
  if (far > 0) {
    let m = bump(x, z, -1950, -260, 880, 1050, 215) + bump(x, z, 1950, -320, 820, 980, 190) + bump(x, z, -1780, -1330, 380, 320, 60);
    m += 55 * sstep(1180, 2000, z) * (0.55 + fbm(x / 400, z / 400));
    h += m * far * (0.82 + 0.3 * fbm(x / 260 + 7, z / 260));
  }
  h += hillH * Math.exp(-(((x + 700) / hillR) ** 2 + ((z + 470) / hillR) ** 2));  // 神社の丘
  return h;
}

export interface RoadDef {
  id: string;
  name: string;
  type: RoadType;
  pts: P2[];
  hs: number[];
  /** 構造 (点ごと): 0 = 土工 (切土・盛土), 1 = トンネル, 2 = 高架・橋 */
  struct?: Uint8Array;
}

export interface Poi { name: string; x: number; z: number; kind: string; desc: string }
export interface Lot { x: number; z: number; w: number; d: number; floors: number; zone: Zone }
export type Zone = 'cbd' | 'mixed' | 'res' | 'old';

export interface TownLayout {
  roads: RoadDef[];
  river: P2[];
  rail: P2[];
  town: { x0: number; x1: number; z0: number; z1: number; cell: number; cbd: P2 };
  lots: Lot[];
  pois: Poi[];
  start: { x: number; z: number; heading: number };
}

const STEP = 2;          // 道路の中心線の間隔 [m]

/**
 * 縦断を自動で決める: 自然地形を平滑化 → 固定点に合わせる → 勾配の上限で削る、を数回繰り返す
 */
export function autoProfile(pts: P2[], opts: { window: number; gmax: number; fixed: { i: number; h: number }[]; minH?: number; base?: (x: number, z: number) => number }) {
  const cum = cumLength(pts), n = pts.length, ds = cum[n - 1] / (n - 1), g = opts.gmax, base = opts.base ?? naturalHeight;
  let h = pts.map(([x, z]) => Math.max(opts.minH ?? -1e9, base(x, z)));
  h = movingAverage(h, Math.round(opts.window / 2 / ds));
  // 固定点から勾配の上限で広がる「通ってよい高さの帯」
  const lo = new Float64Array(n).fill(-1e9), up = new Float64Array(n).fill(1e9);
  for (const f of opts.fixed) for (let i = 0; i < n; i++) {
    const d = Math.abs(cum[i] - cum[f.i]) * g;
    lo[i] = Math.max(lo[i], f.h - d); up[i] = Math.min(up[i], f.h + d);
  }
  for (let i = 0; i < n; i++) if (lo[i] > up[i]) lo[i] = up[i] = (lo[i] + up[i]) / 2;
  // 帯の中で、隣との差を勾配の上限以内に (前から・後ろから)
  h[0] = clamp(h[0], lo[0], up[0]);
  for (let i = 1; i < n; i++) h[i] = clamp(h[i], Math.max(lo[i], h[i - 1] - g * ds), Math.min(up[i], h[i - 1] + g * ds));
  for (let i = n - 2; i >= 0; i--) h[i] = clamp(h[i], Math.max(lo[i], h[i + 1] - g * ds), Math.min(up[i], h[i + 1] + g * ds));
  h = movingAverage(h, Math.round(15 / ds));     // 縦断曲線 (勾配の折れを丸める)
  // 平滑化で固定点からわずかにずれた分を、近く (30 m) だけで戻す
  for (const f of opts.fixed) {
    const d = f.h - h[f.i];
    for (let i = 0; i < n; i++) { const w = 1 - sstep(0, 30, Math.abs(cum[i] - cum[f.i])); if (w > 0) h[i] += d * w; }
  }
  return h;
}

function nearestIndex(pts: P2[], p: P2) {
  let b = Infinity, bi = 0;
  pts.forEach((q, i) => { const d = (q[0] - p[0]) ** 2 + (q[1] - p[1]) ** 2; if (d < b) { b = d; bi = i; } });
  return bi;
}

// 峠: 登り (手設計) + 降りの終盤 (海岸線ロードに合流するよう探索した結果)
const W_UP: Prim[] = (() => {
  const up: Prim[] = [['S', 60, 2], ['C', 70, 28, 3], ['S', 70, 4], ['C', 60, -28, 5], ['S', 60, 6], ['C', 60, 70, 6]];
  // 5・6 本目の直線は 40 m ずつ短くして、5 番目のヘアピンを頂上付近の道路から離す (終点の位置は変わらない)
  [210, 230, 250, 230, 210, 180].forEach((L, i) => { up.push(['S', L, 6.2]); up.push(['C', 22, i % 2 === 0 ? -180 : 180, 4]); });
  up.push(['S', 160, 6], ['C', 70, 30, 5], ['S', 110, 3], ['C', 60, -40, 2], ['S', 90, 0]);
  [190, 170, 190, 170, 190].forEach((L, i) => { up.push(['S', L, -6]); up.push(['C', 28, i % 2 === 0 ? 180 : -180, -4]); });
  return up;
})();
const W_TAIL: Prim[] = [['S', 127.846099, 0], ['C', 98.844773, -109.08344, 0], ['S', 150.142758, 0], ['C', 155.926007, -82.848094, 0], ['S', 316.555067, 0], ['C', 184.574744, 58.917712, 0], ['S', 30, 0]];
const E_UP: Prim[] = (() => {
  const up: Prim[] = [['S', 200, 2], ['C', 110, -75, 4]];
  [280, 300, 280, 300, 280].forEach((L, i) => { up.push(['S', L, 4.6]); if (i < 4) up.push(['C', 50, i % 2 === 0 ? 180 : -180, 3.5]); });
  return up;
})();
const E_TAIL: Prim[] = [['S', 307.148729, 0], ['C', 102.07045, 40.891936, 0], ['S', 195.620522, 0], ['C', 187.156052, -82.701963, 0], ['S', 233.639194, 0], ['C', 117.642518, 27.290327, 0], ['S', 30, 0]];

const TOUGE_BASE = 24;   // 峠の起点 (麓の交差点) の標高

function touge(start: P2, th: number, up: Prim[], tail: Prim[], hEnd: number) {
  const t0 = turtle(start[0], start[1], th, up, 4);
  const hTop = TOUGE_BASE + t0.hs[t0.hs.length - 1];
  const g = (-(hTop - hEnd) / primLength(tail)) * 100;
  const all: Prim[] = up.concat(tail.map((p) => (p[0] === 'S' ? ['S', p[1], g] : ['C', p[1], p[2], g]) as Prim));
  const t = turtle(start[0], start[1], th, all, 4);
  // 4 m 間隔の線形を、曲線のまま 2 m 間隔に取り直す (高さは位置で補間)
  const cum = cumLength(t.pts), pts = catmull(t.pts, STEP), cum2 = cumLength(pts);
  const scale = cum[cum.length - 1] / cum2[cum2.length - 1];
  let j = 0;
  const hs = cum2.map((s0) => {
    const s = s0 * scale;
    while (j < cum.length - 2 && cum[j + 1] < s) j++;
    const u = clamp((s - cum[j]) / (cum[j + 1] - cum[j] || 1), 0, 1);
    return TOUGE_BASE + t.hs[j] + (t.hs[j + 1] - t.hs[j]) * u;
  });
  return { pts, hs };
}

/** 湾岸高速の高架の持ち上げ量 [m] と範囲 (x) */
const EXP_LIFT = 8.5;
const viaductW = (x: number) => sstep(-1080, -760, x) * (1 - sstep(940, 1260, x));

/**
 * 構造の判定: 自然地形より 10 m 以上低ければトンネル (地図の端の山)、5 m 以上高ければ高架。
 * 短い区間 (トンネル 60 m 未満・高架 40 m 未満) は土工のまま
 */
function structOf(pts: P2[], hs: number[]) {
  const n = pts.length, st = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const d = naturalHeight(pts[i][0], pts[i][1]) - hs[i];
    st[i] = d > 10 ? 1 : d < -5 ? 2 : 0;
  }
  const cum = cumLength(pts);
  for (const [kind, minLen] of [[1, 60], [2, 40]] as const) {
    let i = 0;
    while (i < n) {
      if (st[i] !== kind) { i++; continue; }
      let j = i; while (j < n && st[j] === kind) j++;
      if (cum[j - 1] - cum[i] < minLen) for (let k = i; k < j; k++) st[k] = 0;
      i = j;
    }
  }
  return st;
}

export function buildTownLayout(): TownLayout {
  const roads: RoadDef[] = [];
  const add = (r: RoadDef) => { roads.push(r); return r; };

  // ---- 峠 ----
  const W_START: P2 = [-1100, 140], E_START: P2 = [1100, 150];
  const wt = touge(W_START, Math.PI, W_UP, W_TAIL, 24);
  const et = touge(E_START, 0, E_UP, E_TAIL, 26);
  add({ id: 'wtouge', name: '西峠', type: 'touge', ...wt });
  add({ id: 'etouge', name: '東峠', type: 'touge-wide', ...et });
  const wE = wt.pts[wt.pts.length - 1], eE = et.pts[et.pts.length - 1];

  // ---- 海岸線ロード: 岬の灯台 → 西峠との交差 → 浜 → 東峠の終点 ----
  const coastRoadZ = (x: number) => coastZ(x) + 130;
  {
    const P: P2[] = [];
    for (let x = -1790; x <= 2150; x += 140) {
      if (Math.abs(x - wE[0]) < 90 || Math.abs(x - eE[0]) < 90) continue;
      P.push([x, coastRoadZ(x)]);
    }
    P.push([wE[0], wE[1]], [eE[0], eE[1]]);
    P.sort((p, q) => p[0] - q[0]);
    const end = P.findIndex((p) => p[0] === eE[0]);
    const pts = catmull(P.slice(0, end + 1), STEP);
    const iW = nearestIndex(pts, wE), iA = nearestIndex(pts, [0, coastRoadZ(0)]);
    const fixed = [{ i: iW, h: wt.hs[wt.hs.length - 1] }, { i: pts.length - 1, h: et.hs[et.hs.length - 1] }];
    // 中央大通りとの交差は大通り (自然地形どおり) の高さ
    fixed.push({ i: iA, h: naturalHeight(pts[iA][0], pts[iA][1]) });
    add({ id: 'coast', name: '海岸線ロード', type: 'coast', pts, hs: autoProfile(pts, { window: 160, gmax: 0.065, fixed, minH: 3 }) });
  }

  // ---- 湾岸高速 (東西) ----
  const expPts = catmull([[-2480, 1260], [-2050, 1400], [-1550, 1520], [-1050, 1610], [-520, 1580], [0, 1510], [520, 1500], [1020, 1580], [1520, 1630], [2020, 1530], [2480, 1380]], STEP);
  {
    // 縦断は両端の山を無視して決める (山の中はトンネル)。街の南 (x −760〜940) は 8.5 m 持ち上げて高架にする
    const base = (x: number, z: number) => naturalHeight(x, z) - edgeMountains(x, z);
    const i0 = nearestIndex(expPts, [0, 1510]);
    const hs = autoProfile(expPts, { window: 400, gmax: 0.036, base, fixed: [{ i: i0, h: base(expPts[i0][0], expPts[i0][1]) }] });
    for (let i = 0; i < hs.length; i++) hs[i] += EXP_LIFT * viaductW(expPts[i][0]);
    // 潮見IC (中央大通りが取り付く所) の前後 50 m は盛土 (橋台)
    const struct = structOf(expPts, hs), cum = cumLength(expPts);
    for (let i = 0; i < hs.length; i++) if (struct[i] === 2 && Math.abs(cum[i] - cum[i0]) < 50) struct[i] = 0;
    add({ id: 'exp', name: '湾岸高速', type: 'expressway', pts: expPts, hs, struct });
  }
  const expH = (p: P2) => { const r = roads.find((q) => q.id === 'exp')!; return r.hs[nearestIndex(r.pts, p)]; };
  const snapExp = (p: P2): P2 => { const i = nearestIndex(expPts, p); return [expPts[i][0], expPts[i][1]]; };

  // ---- 中央大通り (南北): 浜から高速の潮見ICまで ----
  {
    const z0 = coastZ(0) + 70, ic = snapExp([0, 1510]);
    const pts: P2[] = [];
    for (let z = z0; z < ic[1] - 1; z += STEP) pts.push([0, z]);
    pts.push(ic);
    // 高架の高速へ: 最後の 280 m で 8.5 m 上る (盛土)
    const zEnd = ic[1];
    add({ id: 'avenue', name: '中央大通り', type: 'avenue', pts, hs: pts.map(([x, z]) => naturalHeight(x, z) + EXP_LIFT * sstep(zEnd - 290, zEnd - 10, z)) });
  }

  // ---- 連絡道 (高速IC ↔ 峠の麓) と、街から峠の麓への接続路 ----
  {
    const ws = snapExp([-1250, 1580]);
    const w = catmull([ws, [-1280, 1200], [-1240, 700], [-1180, 330], W_START], STEP);
    add({ id: 'wlink', name: '西連絡道', type: 'link', pts: w, hs: autoProfile(w, { window: 400, gmax: 0.06, fixed: [{ i: 0, h: expH(ws) }, { i: w.length - 1, h: TOUGE_BASE }] }) });
    const es = snapExp([1300, 1610]);
    const e = catmull([es, [1330, 1200], [1250, 700], [1180, 330], E_START], STEP);
    add({ id: 'elink', name: '東連絡道', type: 'link', pts: e, hs: autoProfile(e, { window: 400, gmax: 0.06, fixed: [{ i: 0, h: expH(es) }, { i: e.length - 1, h: TOUGE_BASE }] }) });
    const wc = catmull([[-960, 120], [-1000, 121], [-1060, 136], W_START], STEP);
    add({ id: 'wconn', name: '西峠入口', type: 'touge-wide', pts: wc, hs: autoProfile(wc, { window: 40, gmax: 0.08, fixed: [{ i: 0, h: townGrade(-960, 120) }, { i: wc.length - 1, h: TOUGE_BASE }] }) });
    const ec = catmull([[960, 120], [1000, 121], [1060, 147], E_START], STEP);
    add({ id: 'econn', name: '東峠入口', type: 'touge-wide', pts: ec, hs: autoProfile(ec, { window: 40, gmax: 0.08, fixed: [{ i: 0, h: townGrade(960, 120) }, { i: ec.length - 1, h: TOUGE_BASE }] }) });
  }

  // ---- 街 (120 m 格子) ----
  const town = { x0: -960, x1: 960, z0: -840, z1: 840, cell: 120, cbd: [60, -100] as P2 };
  const line = (id: string, name: string, type: RoadType, a: P2, b: P2) => {
    // まっすぐな街路は 12 m 間隔。ただし交差点の舗装幅の中は 3 m 間隔にして、
    // 交わる道路の路面にそろえられるようにする
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const ax = Math.abs(b[0] - a[0]) > Math.abs(b[1] - a[1]) ? 0 : 1;
    const ts = new Set<number>();
    const n = Math.max(1, Math.round(L / 12));
    for (let k = 0; k <= n; k++) ts.add(+(L * k / n).toFixed(3));
    for (let c = Math.ceil(Math.min(a[ax], b[ax]) / town.cell) * town.cell; c <= Math.max(a[ax], b[ax]); c += town.cell) {
      const t = Math.abs(c - a[ax]);
      for (const d of [-6, -3, 0, 3, 6]) if (t + d > 0 && t + d < L) ts.add(+(t + d).toFixed(3));
    }
    const tl = [...ts].sort((p, q) => p - q).filter((t, i, A) => i === 0 || t - A[i - 1] > 0.5);
    const pts: P2[] = tl.map((t) => [a[0] + (b[0] - a[0]) * t / L, a[1] + (b[1] - a[1]) * t / L]);
    return add({ id, name, type, pts, hs: pts.map(([x, z]) => townGrade(x, z)) });
  };
  const coast = roads.find((r) => r.id === 'coast')!;
  for (let x = town.x0; x <= town.x1; x += town.cell) {
    if (x === 0) continue;                       // 中央大通り
    const col = x % 360 === 0;
    line(`sx${x}`, col ? '補助幹線' : '街路', col ? 'collector' : 'local', [x, town.z0], [x, town.z1]);
    if (col) {                                   // 補助幹線は海岸線ロードまで延ばす
      const zc = coastRoadZ(x);
      // 高架ぎみの海岸線ロードから街へ: 両端の高さを固定し、勾配 7% 以内でつなぐ
      const r = line(`sxn${x}`, '海岸への道', 'collector', [x, zc], [x, town.z0]);
      const hc = coast.hs[nearestIndex(coast.pts, [x, zc])];
      r.hs = autoProfile(r.pts, { window: 24, gmax: 0.07, base: townGrade, fixed: [{ i: 0, h: hc }, { i: r.pts.length - 1, h: townGrade(x, town.z0) }] });
    }
  }
  for (let z = town.z0; z <= town.z1; z += town.cell) {
    const art = z === -120, col = (z + 120) % 360 === 0;
    line(`sz${z}`, art ? '駅前通り' : col ? '補助幹線' : '街路', art ? 'arterial' : col ? 'collector' : 'local', [town.x0, z], [town.x1, z]);
  }

  // ---- 川・鉄道 ----
  // 川: 西の山すそ (西連絡道の東) から街を斜めに流れて漁港へ
  const river = catmull([[-1120, 405], [-950, 430], [-740, 240], [-640, -80], [-520, -380], [-440, -700], [-400, -980], [-390, coastZ(-390) - 20]], 6);
  const rail = catmull([[-2500, 410], [-1500, 360], [-600, 305], [600, 300], [1500, 340], [2500, 400]], 6);

  // ---- 鉄道 (複線)。街の外は山の中へトンネルで入る (坑口の手前まで) ----
  {
    const pts = rail.filter(([x]) => x > -1040 && x < 1040).filter((p, i, A) => i === 0 || Math.hypot(p[0] - A[i - 1][0], p[1] - A[i - 1][1]) > 1);
    // 街の中 (|x| ≤ 940) は街路と同じ高さ、外は 2% までで坑口へ (切通し)
    const fixed = pts.map(([x, z], i) => ({ i, h: townGrade(x, z), x })).filter((f) => Math.abs(f.x) <= 940 && f.i % 10 === 0);
    add({ id: 'rail', name: '鉄道 (線路)', type: 'railway', pts, hs: autoProfile(pts, { window: 60, gmax: 0.02, base: townGrade, fixed }) });
  }
  // 建物の敷地は道路網ができてから blocks.ts で決める
  const lots: Lot[] = [];

  const top = (r: { pts: P2[]; hs: number[] }) => r.pts[r.hs.indexOf(Math.max(...r.hs))];
  const wTop = top(wt), eTop = top(et);
  const pois: Poi[] = [
    { name: '潮見駅', x: 180, z: 300, kind: 'station', desc: '駅前広場とバスターミナル' },
    { name: '中央大通り', x: 0, z: -420, kind: 'road', desc: '片側2車線の幹線' },
    { name: '旧市街', x: -540, z: -660, kind: 'old', desc: '細い路地 (M1)' },
    { name: '潮見神社', x: -700, z: -470, kind: 'shrine', desc: '小さな丘の上' },
    { name: 'コンテナヤード', x: 1150, z: -700, kind: 'port', desc: '広い空き地' },
    { name: '漁港', x: -390, z: coastZ(-390) + 30, kind: 'port', desc: '川の河口' },
    { name: '灯台', x: -1790, z: -1560, kind: 'light', desc: '岬の先端' },
    { name: '海浜公園', x: 360, z: coastZ(360) + 60, kind: 'park', desc: '砂浜と駐車場' },
    { name: '西峠 頂上', x: wTop[0], z: wTop[1], kind: 'pa', desc: 'テクニカルな峠の頂上' },
    { name: '東峠 頂上', x: eTop[0], z: eTop[1], kind: 'pa', desc: 'ハイスピードな峠の頂上' },
    { name: '潮見IC', x: 0, z: 1510, kind: 'ic', desc: '中央大通りと高速の接続' },
    { name: '西IC', x: -1250, z: 1580, kind: 'ic', desc: '西連絡道の入口' },
    { name: '東IC', x: 1300, z: 1610, kind: 'ic', desc: '東連絡道の入口' },
  ];

  return { roads, river, rail, town, lots, pois, start: { x: 0, z: 640, heading: 0 } };
}
