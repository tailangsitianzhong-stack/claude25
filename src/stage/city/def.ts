/**
 * 瑞都 (C3): 潮見の西、山を越えた先の大都会。北は湾、東は潮見との境の山並み、西と南は丘。
 * 盆地いっぱいに 180 m の格子の街路 (全交差点に信号)、片側 4 車線の大幹線、斜めの大通り、
 * 環状の高架の高速 (都心環状線) と、南の高速 (東の山のトンネルから潮見へ) を 放射線で結ぶ。
 *
 *          湾 (北)
 *   ┌───────────────────────── 海岸通り ──┐ 海沿いの道 → (東の岬のトンネル)
 *   │   ╭──────── 環状線 ────────╮          │
 *   │   │           │ ／          │          │ 峠道 → (東の山のトンネル)
 *   │ 川│  大幹線 ───┼──── 斜めの大通り    │
 *   │   │           │             │          │
 *   │   ╰───────────┬─────────────╯          │
 *   └──────── 放射線 │ ──────────────────────┘
 *   ══ 高速 ════ IC ═╧═ JCT ════════ IC ═══════ → 東のトンネル (潮見へ)
 */
import { catmull, clamp, cumLength, sstep, type P2 } from '../geom';
import type { RoadType } from '../scale';
import { buildCityExtras, mallPad } from './extras';
import {
  autoProfile, buildTrumpet, IC, nearestIndex, rampStruct, rounded, structOf,
  type Interchange, type Poi, type RoadDef, type TownLayout, type Zone,
} from '../town/layout';
import type { MapDef } from '../town/mapdef';
import { emptyFarm } from '../town/mapdef';
import { roadGate } from '../town/gates';
import type { Gate } from '../stage';
import { planCityBlock } from './blocks';
import { buildCityRail, cityRailSide, railKeepOut, RAIL_Z, STATION_X } from './rail';

const STEP = 2;

// ---- 土地 ----
function hash(ix: number, iz: number) {
  let h = (Math.imul(ix, 374761393) + Math.imul(iz, 668265263) + 977) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}
function vnoise(x: number, z: number) {
  const ix = Math.floor(x), iz = Math.floor(z), fx = x - ix, fz = z - iz, u = fx * fx * (3 - 2 * fx), v = fz * fz * (3 - 2 * fz);
  const a = hash(ix, iz), b = hash(ix + 1, iz), c = hash(ix, iz + 1), d = hash(ix + 1, iz + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
function fbm(x: number, z: number) { let s = 0, a = 0.5, f = 1; for (let i = 0; i < 4; i++) { s += a * vnoise(x * f, z * f); f *= 2; a *= 0.5; } return s; }

/** 海岸線: 海は z < cityCoastZ(x)。湾の両端は 東の岬・西の岬で北へ張り出す */
export const cityCoastZ = (x: number) => -1235 + 20 * Math.sin(x / 310 + 1) - 520 * sstep(1500, 2450, x) - 420 * sstep(1650, 2450, -x);

/** 盆地の地面 (山を除く): 海から南へ ゆるく上がる (0.6%)。街の中は なめらか */
function basin(x: number, z: number) {
  const d = z - cityCoastZ(x);
  if (d < 0) return -Math.min(40, 1.5 - d * 0.06);
  return Math.min(6 + 0.006 * (z + 1235), 1 + d * 0.06);
}
/** 山と丘: 東の山並み (潮見との境)、西の丘、南の丘。街の中 (盆地) には 0 */
function hills(x: number, z: number) {
  const east = 250 * sstep(1620, 2330, x) * (0.8 + 0.2 * Math.cos((z + 200) / 700));
  const west = 150 * sstep(-1640, -2350, x);
  const south = 115 * sstep(1400, 1950, z) * (0.7 + 0.3 * sstep(-400, 1600, Math.abs(x)));
  const m = Math.max(east, west) + south * (1 - 0.4 * Math.max(east, west) / 250);
  // 海ぎわは 狭い平地 (海沿いの道の通る棚) を残す
  const shelf = sstep(35, 260, z - cityCoastZ(x));
  return m * shelf * (0.78 + 0.44 * fbm(x / 330 + 3, z / 330 - 5));
}
export function cityNatural(x: number, z: number) {
  const b = basin(x, z);
  return b < 0 ? b - 0.3 * hills(x, z) * sstep(0, -30, b) : b + hills(x, z);
}

// ---- 道路の配置 ----
/** 街の格子 */
const GRID = { x0: -1440, x1: 1440, z0: -1080, z1: 1080, cell: 180 };
/** 環状線 (角の丸い長方形)。中心線は 格子の街区の中ほど */
const RING = { X: 990, Z: 810, R: 460 };
/** 高速 (南): z 一定の直線の区間 */
const EXP_Z = 1330;
/** 跨道橋 (大幹線 z = 360 が 中央通り x = 0 を越える) と アンダーパス (中央通りが 大幹線 z = −360 の下をくぐる) */
const OVER = { z: 360, h: 7.2, a: 162, b: 32 };
/** 側道の中心線: 本線 (大幹線) の中心から */
export const FRONT_OFF = 30.6;
const UNDER = { z: -360, h: -6.8, a: 162, b: 32 };
/** スクランブル交差点 */
const SCRAMBLE: P2[] = [[0, 0], [-360, -180]];
/** 斜めの大通り: x + z = DIAG (格子の交差点を通らないよう 半区画ずらす) */
const DIAG = 90;

const BOULEVARD_X = new Set([0, -720, 720]), BOULEVARD_Z = new Set([-360, 360]);
const ARTERIAL_X = new Set([-1440, -1080, -360, 360, 1080, 1440]), ARTERIAL_Z = new Set([-1080, -720, 0, 720, 1080]);

/** 台形の持ち上げ: |t| ≤ b で h、a で 0 */
const trap = (t: number, h: number, a: number, b: number) => h * clamp((a - Math.abs(t)) / (a - b), 0, 1);

function ringPath(): P2[] {
  const { X, Z, R } = RING, out: P2[] = [];
  const push = (p: P2) => { const q = out[out.length - 1]; if (!q || Math.hypot(p[0] - q[0], p[1] - q[1]) > 1e-6) out.push(p); };
  const line = (a: P2, b: P2) => { const n = Math.max(1, Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) / STEP)); for (let k = 0; k <= n; k++) push([a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n]); };
  const arc = (cx: number, cz: number, a0: number) => { const n = Math.ceil(R * Math.PI / 2 / STEP); for (let k = 0; k <= n; k++) { const a = a0 + Math.PI / 2 * k / n; push([cx + R * Math.cos(a), cz + R * Math.sin(a)]); } };
  // 東の辺の中ほど → 南へ → 南の辺を西へ → 西の辺を北へ → 北の辺を東へ → 東の辺の中ほど (時計回り = 外回り)
  line([X, 0], [X, Z - R]); arc(X - R, Z - R, 0);
  line([X - R, Z], [-X + R, Z]); arc(-X + R, Z - R, Math.PI / 2);
  line([-X, Z - R], [-X, -Z + R]); arc(-X + R, -Z + R, Math.PI);
  line([-X + R, -Z], [X - R, -Z]); arc(X - R, -Z + R, Math.PI * 1.5);
  line([X, -Z + R], [X, 0]);
  return out;
}

export function buildCityLayout(): TownLayout {
  const roads: RoadDef[] = [];
  const add = (r: RoadDef) => { roads.push(r); return r; };
  const nat = cityNatural;
  const interchanges: Interchange[] = [];
  const rampDefs: RoadDef[] = [];

  // ---- 高速 (南): 西の丘のトンネル → 盆地の南を高架で → 東の山のトンネル (潮見へ) ----
  const expPts = catmull([[-2490, 1080], [-2150, 1175], [-1800, 1280], [-1500, EXP_Z], [-1000, EXP_Z], [0, EXP_Z], [1000, EXP_Z], [1500, EXP_Z], [1850, 1265], [2200, 1140], [2490, 1030]], STEP);
  const exp = (() => {
    const i0 = nearestIndex(expPts, [0, EXP_Z]);
    const hs = autoProfile(expPts, { window: 400, gmax: 0.036, base: basin, fixed: [{ i: i0, h: basin(0, EXP_Z) }] });
    // 盆地の中 (|x| < 1460) は 9 m 持ち上げて高架 (勾配 3.6% 以内に収まるよう 440 m かけて)
    for (let i = 0; i < hs.length; i++) { const x = expPts[i][0]; hs[i] += 9 * sstep(-1900, -1460, x) * (1 - sstep(1460, 1900, x)); }
    return add({ id: 'exp', name: '瑞都高速', type: 'expressway', pts: expPts, hs, struct: structOf(expPts, hs, nat) });
  })();

  // ---- 都心環状線 (高架)。端どうしでつながる 2 本 (南半分・北半分) ----
  const ring = ringPath();
  const half = nearestIndex(ring, [-RING.X, 0]);
  const ringH = (x: number, z: number) => basin(x, z) + 10;
  const ringHalf = (id: string, pts: P2[]) => {
    const hs = autoProfile(pts, { window: 200, gmax: 0.03, base: ringH, fixed: [{ i: 0, h: ringH(pts[0][0], pts[0][1]) }, { i: pts.length - 1, h: ringH(pts[pts.length - 1][0], pts[pts.length - 1][1]) }] });
    return add({ id, name: '都心環状線', type: 'expressway', pts, hs, struct: structOf(pts, hs, nat) });
  };
  const ringS = ringHalf('ring-s', ring.slice(0, half + 1));
  ringHalf('ring-n', ring.slice(half));

  // ---- IC・JCT (トランペット型) ----
  const trumpet = (id: string, name: string, main: RoadDef, at: P2, level: (h: number) => number, dirs?: [string, string]) => {
    const i = nearestIndex(main.pts, at);
    const t = buildTrumpet(id, name, main.pts, main.hs, at[0], level(main.hs[i]), { at, dirs });
    interchanges.push(t.def); rampDefs.push(...t.ramps);
    return t;
  };
  const icW = trumpet('icw', '瑞都西IC', exp, [-900, EXP_Z], () => nat(-900, EXP_Z - 60));
  const icE = trumpet('ice', '瑞都東IC', exp, [1080, EXP_Z], () => nat(1080, EXP_Z - 60));
  // 放射線は 高速と環状線の どちらの上も越える (+7.5 m)
  const jctS = trumpet('jct', '瑞都JCT', exp, [90, EXP_Z], (h) => h + 7.5);
  const jctR = trumpet('jcr', '環状南JCT', ringS, [90, RING.Z], (h) => h + 7.5, ['外回り', '内回り']);

  // 取付道路: IC の分かれ目から北へ、格子の南の端の道路 (z = 1080) まで
  const stem = (id: string, name: string, t: typeof icW, x: number) => {
    const a = t.map(0, IC.fork), n = Math.round(Math.hypot(a[0] - x, a[1] - GRID.z1) / STEP);
    const pts: P2[] = Array.from({ length: n + 1 }, (_, k) => [a[0] + (x - a[0]) * k / n, a[1] + (GRID.z1 - a[1]) * k / n] as P2);
    add({ id, name, type: 'link', pts, hs: pts.map(([px, pz]) => nat(px, pz)) });
  };
  stem('icw-stem', '瑞都西IC 取付道路', icW, -900);
  stem('ice-stem', '瑞都東IC 取付道路', icE, 1080);
  // 放射線 (高架の連絡路): 瑞都JCT ↔ 環状南JCT
  {
    const a = jctS.map, b = jctR.map, JA = jctS.def.junction, JR = jctR.def.junction;
    const pts = catmull([a(0, IC.fork), a(0, JA), a(0, JA + 20), b(0, JR + 20), b(0, JR), b(0, IC.fork)], STEP);
    const iA = nearestIndex(pts, a(0, JA + 20)), iB = nearestIndex(pts, b(0, JR + 20));
    const fixed: { i: number; h: number }[] = [];
    for (let i = 0; i <= iA; i += 5) fixed.push({ i, h: jctS.def.stemLevel });
    for (let i = iB; i < pts.length; i += 5) fixed.push({ i, h: jctR.def.stemLevel });
    fixed.push({ i: pts.length - 1, h: jctR.def.stemLevel });
    const hs = autoProfile(pts, { window: 60, gmax: 0.05, base: (x, z) => basin(x, z) + 17, fixed });
    add({ id: 'rad', name: '放射線', type: 'link', pts, hs, struct: structOf(pts, hs, nat) });
  }
  // ランプは 取付道路・放射線より後 (同じ順位の交差点の高さは 先の道路に合わせる)
  for (const r of rampDefs) r.struct = rampStruct(r, [...roads, ...rampDefs], nat);
  for (const r of rampDefs) add(r);

  // ---- 格子の街路 ----
  const line = (id: string, name: string, type: RoadType, a: P2, b: P2, lift?: (t: number, x: number, z: number) => number) => {
    // まっすぐな街路は 12 m 間隔。交差点の舗装の中は 3 m 間隔
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const ax = Math.abs(b[0] - a[0]) > Math.abs(b[1] - a[1]) ? 0 : 1;
    const ts = new Set<number>();
    const n = Math.max(1, Math.round(L / (lift ? 4 : 12)));
    for (let k = 0; k <= n; k++) ts.add(+(L * k / n).toFixed(3));
    for (let c = Math.ceil(Math.min(a[ax], b[ax]) / GRID.cell) * GRID.cell; c <= Math.max(a[ax], b[ax]); c += GRID.cell) {
      const t = Math.abs(c - a[ax]);
      for (const d of [-12, -6, -3, 0, 3, 6, 12]) if (t + d > 0 && t + d < L) ts.add(+(t + d).toFixed(3));
    }
    const tl = [...ts].sort((p, q) => p - q).filter((t, i, A) => i === 0 || t - A[i - 1] > 0.5);
    const pts: P2[] = tl.map((t) => [a[0] + (b[0] - a[0]) * t / L, a[1] + (b[1] - a[1]) * t / L]);
    const up = pts.map(([x, z], i) => (lift ? lift(tl[i], x, z) : 0));
    // 持ち上げの角は ±12 m の移動平均で丸める
    const sm = up.map((_, i) => { let s = 0, c = 0; for (let k = 0; k < pts.length; k++) if (Math.abs(tl[k] - tl[i]) <= 12) { s += up[k]; c++; } return s / c; });
    const hs = pts.map(([x, z], i) => nat(x, z) + sm[i]);
    const struct = lift ? new Uint8Array(pts.length).map((_, i) => (sm[i] > 0.8 ? 2 : 0)) : undefined;
    return add({ id, name, type, pts, hs, struct });
  };
  const nsName = (x: number) => (x === 0 ? '中央通り' : BOULEVARD_X.has(x) ? (x < 0 ? '西大通り' : '東大通り') : ARTERIAL_X.has(x) ? '幹線道路' : '街路');
  const ewName = (z: number) => (z === -1080 ? '海岸通り' : z === -360 ? '北大通り' : z === 360 ? '南大通り' : ARTERIAL_Z.has(z) ? '幹線道路' : '街路');
  for (let x = GRID.x0; x <= GRID.x1; x += GRID.cell) {
    const type: RoadType = BOULEVARD_X.has(x) ? 'boulevard' : ARTERIAL_X.has(x) ? 'arterial' : 'collector';
    // 中央通りは 北大通りの下を アンダーパスでくぐる
    const lift = x === 0 ? (_t: number, _x: number, z: number) => trap(z - UNDER.z, UNDER.h, UNDER.a, UNDER.b) : undefined;
    line(x === 0 ? 'avenue' : `sx${x}`, nsName(x), type, [x, GRID.z0], [x, GRID.z1], lift);
  }
  for (let z = GRID.z0; z <= GRID.z1; z += GRID.cell) {
    const type: RoadType = BOULEVARD_Z.has(z) ? 'boulevard' : ARTERIAL_Z.has(z) ? 'arterial' : 'collector';
    // 南大通りは 中央通りの上を 跨道橋で越える。北大通りは アンダーパスの上を 橋で渡る
    const lift = z === OVER.z ? (_t: number, x: number) => trap(x, OVER.h, OVER.a, OVER.b) : undefined;
    const r = line(`sz${z}`, ewName(z), type, [GRID.x0, z], [GRID.x1, z], lift);
    if (z === UNDER.z) r.struct = new Uint8Array(r.pts.length).map((_, i) => (Math.abs(r.pts[i][0]) <= 26 ? 2 : 0));
  }
  // ---- 側道 (C): アンダーパス (中央通り) と 跨道橋 (南大通り) の 両側の 地上の道路。格子の交差点から 交差点まで ----
  // 中心線は 本線の中心から FRONT_OFF (擁壁の線 23.8 m + 壁の厚さ・すき間 0.75 m + 側道の歩道 2.5 m + 半幅 3.5 m)
  for (const sd of [-1, 1]) {
    line(sd < 0 ? 'fr-uw' : 'fr-ue', '中央通り 側道', 'frontage', [sd * FRONT_OFF, UNDER.z - GRID.cell], [sd * FRONT_OFF, UNDER.z + GRID.cell]);
    line(sd < 0 ? 'fr-on' : 'fr-os', '南大通り 側道', 'frontage', [-GRID.cell, OVER.z + sd * FRONT_OFF], [GRID.cell, OVER.z + sd * FRONT_OFF]);
  }

  // ---- 斜めの大通り (北東の海岸通り → 南西)。格子とは 街区の中ほどで交わる ----
  {
    const a: P2 = [DIAG - GRID.z0, GRID.z0], b: P2 = [DIAG - GRID.z1, GRID.z1];
    const n = Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) / STEP);
    const pts: P2[] = Array.from({ length: n + 1 }, (_, k) => [a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n] as P2);
    add({ id: 'diag', name: '瑞都斜め通り', type: 'avenue', pts, hs: pts.map(([x, z]) => nat(x, z)) });
  }

  // ---- 海沿いの道 (海岸通りの東の端 → 東の岬のトンネル。C7 で 潮見の海岸線ロードへ) ----
  {
    const shore = (x: number, d = 55): P2 => [x, cityCoastZ(x) + d];
    const e0 = shore(2140, 75);   // ここから東の端まで まっすぐ (出入口の前後)
    const pts = catmull([[GRID.x1, GRID.z0], [1560, -1150], shore(1700), shore(1860), shore(2020), e0, [(e0[0] + 2490) / 2, (e0[1] - 1660) / 2], [2490, -1660]], STEP);
    const hs = autoProfile(pts, { window: 120, gmax: 0.06, base: (x, z) => Math.max(4, basin(x, z)), fixed: [{ i: 0, h: nat(GRID.x1, GRID.z0) }], minH: 4 });
    add({ id: 'coast', name: '瑞都 海沿いの道', type: 'coast', pts, hs, struct: structOf(pts, hs, nat) });
  }
  // ---- 峠道 (北大通りの東の端 → 東の山を つづら折りで登り トンネルへ。C7 で 潮見の西峠へ) ----
  {
    // 斜面を 南北に横切る区間を ヘアピンでつなぐ (つづら折り)。3 本目の途中から トンネル
    const corners: P2[] = [[GRID.x1, UNDER.z], [1650, -360]];
    for (let k = 0; k < 5; k++) {
      const x = 1650 + 70 * k, [za, zb] = k % 2 ? [-330, -660] : [-660, -330];
      if (k) corners.push([x, zb]);
      corners.push([x, za]);
    }
    corners.push([2490, -640]);
    const pts = rounded(corners, 32, STEP);
    const hs = autoProfile(pts, { window: 360, gmax: 0.085, base: nat, fixed: [{ i: 0, h: nat(GRID.x1, UNDER.z) }] });
    add({ id: 'pass', name: '瑞都峠', type: 'touge', pts, hs, struct: structOf(pts, hs, nat) });
  }

  // ランプの構造を 格子の街路まで そろってから 決め直す (街路の上を 盛土で越えて 街路を埋めないように)
  for (const r of rampDefs) r.struct = rampStruct(r, roads, nat, true);

  // ---- 鉄道 (C6): 東の山のトンネル (潮見へ) → 街を高架で東西に → 西の丘のトンネル ----
  add(buildCityRail(nat, basin, roads));

  // ---- 川 (南の丘 → 盆地の西を北へ → 湾) ----
  const river = catmull([[-1660, 1980], [-1480, 1640], [-1300, 1380], [-1175, 1120], [-1190, 820], [-1150, 470], [-1185, 110], [-1160, -280], [-1185, -680], [-1170, -1020], [-1175, cityCoastZ(-1175) - 40]], 6);

  const pois: Poi[] = [
    { name: '瑞都中央交差点', x: 0, z: 0, kind: 'road', desc: 'スクランブル交差点' },
    { name: '中央通り', x: 0, z: -620, kind: 'road', desc: '片側4車線の大幹線' },
    { name: '南大通り 跨道橋', x: 0, z: OVER.z, kind: 'road', desc: '中央通りを越える' },
    { name: '北大通り アンダーパス', x: 0, z: UNDER.z, kind: 'road', desc: '中央通りがくぐる' },
    { name: '瑞都斜め通り', x: 540, z: -450, kind: 'road', desc: '格子を斜めに横切る' },
    { name: '都心環状線', x: -RING.X, z: 0, kind: 'road', desc: '高架の環状線' },
    { name: '瑞都JCT', x: 90, z: EXP_Z, kind: 'ic', desc: '高速と放射線' },
    { name: '環状南JCT', x: 90, z: RING.Z, kind: 'ic', desc: '放射線と環状線' },
    { name: '瑞都西IC', x: -900, z: EXP_Z, kind: 'ic', desc: '高速の入口 (西)' },
    { name: '瑞都東IC', x: 1080, z: EXP_Z, kind: 'ic', desc: '高速の入口 (東)' },
    { name: '瑞川', x: -1170, z: 300, kind: 'river', desc: '街の西を流れる川' },
    { name: '瑞都峠', x: 1980, z: -250, kind: 'pa', desc: '潮見の西峠へ (C7)' },
    { name: '瑞都駅', x: STATION_X, z: RAIL_Z, kind: 'station', desc: '高架の駅 (島式 2 面 4 線)' },
  ];

  return {
    roads, river, waterways: [{ id: 'river', name: '瑞川', kind: 'river', pts: river }], ponds: [], groves: [], rail: [],
    town: { ...GRID, cbd: [0, 0] }, lots: [], pois, start: { x: -8, z: 560, heading: 0 }, interchanges,
  };
}

function cityZone(_l: TownLayout, x: number, z: number): Zone {
  const d = Math.hypot(x, z * 1.15);
  return d < 760 ? 'cbd' : d < 1250 ? 'mixed' : 'res';
}

/** 瑞都の信号: 格子・斜めの大通り・取付道路の 平面の交差点はすべて (高速・ランプは除く) */
function citySignalized(a: { rank: number; type: string; sec: { oneWay?: boolean } }, b: typeof a) {
  const ok = (r: typeof a) => r.rank >= 3 && !r.sec.oneWay && r.type !== 'expressway' && r.type !== 'railway';
  return ok(a) && ok(b);
}

export const CITY_DEF: MapDef = {
  key: 'city',
  name: '瑞都',
  bounds: { x0: -2500, x1: 2500, z0: -2000, z1: 2000 },
  // 擁壁: 格子の街の中 (郊外の IC は 土の盛土のまま)
  walls: { x0: -1500, x1: 1500, z0: -1100, z1: 1100 },
  natural: cityNatural,
  coastZ: cityCoastZ,
  layout: buildCityLayout,
  zoneAt: cityZone,
  keepOut: railKeepOut(),
  railRect: true,
  cbdFloors: { base: 6, extra: 10, radius: 900, jitter: 3 },
  planBlock: planCityBlock,
  sites: () => ({ pads: [mallPad()], islands: [] }),
  extras: buildCityExtras,
  railSide: cityRailSide,
  farm: () => emptyFarm(),
  signalized: citySignalized,
  signalPlan: (x, z) => (SCRAMBLE.some(([sx, sz]) => Math.hypot(x - sx, z - sz) < 25) ? 2 : 0),
  freeSignals: ['diag', 'fr-uw', 'fr-ue', 'fr-on', 'fr-os'],
  gates: (st) => {
    // 東の端のトンネル 3 本 → 潮見の西の端 (高速・西峠の旧道・岬トンネル)
    const road = (id: string) => st.net.roads.find((r) => r.id === id);
    const out: Gate[] = [];
    for (const [id, name, to] of [['exp', '瑞都高速 (東・潮見方面)', 'exp'], ['pass', '瑞都峠 (東・潮見 西峠方面)', 'kyudo'], ['coast', '海沿いの道 (東・潮見 海岸線方面)', 'misaki']] as const) {
      const r = road(id);
      if (r) out.push(roadGate(r, id, name, r.length - 120, 1, r.length - 200, { map: 'town', gate: to }));
    }
    return out;
  },
};

/** 検査用: 道路の点ごとの 自然地形との差 (盛土・切土・高架・トンネル) の確かめに使う */
export const CITY_CONST = { GRID, RING, EXP_Z, OVER, UNDER, SCRAMBLE, DIAG, cumLength };
