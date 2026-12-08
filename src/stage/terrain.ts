/**
 * 地形: 4 m 格子の高さ場。
 *  1) 自然な地形 (8 m で計算して補間)
 *  2) 道路に合わせた大きな整形 (道路の高さとの差を σ=100 m でぼかして足す → 峠は山の鞍部を通る形になる)
 *  3) 道路ごとの切土・盛土 (路肩の外 2 m は路面と同じ高さ、その先は 1:1.5 の法面で元の地形へ)
 *  4) 川の水路
 * three.js に依存しない。
 */
import { TOWN_LAND, type Land, type Pond, type TownLayout, type WaterKind, type WaterLink } from './town/layout';
import { padH, polyEdgeDist, inPoly, type Sites } from './town/sites';
import { RoadNetwork, type Road } from './roads';
import { SCALE } from './scale';
import { segProject, sstep } from './geom';
import { planWalls, type RetWall } from './retaining';

export const enum Ground { Grass = 0, Sand = 1, Lot = 2, River = 3, Verge = 4, Rock = 5, Sea = 6 }

export class Heightfield {
  constructor(readonly x0: number, readonly z0: number, readonly step: number, readonly nx: number, readonly nz: number, readonly h: Float32Array) {}
  sample(x: number, z: number) {
    const fx = Math.min(Math.max((x - this.x0) / this.step, 0), this.nx - 1.001), fz = Math.min(Math.max((z - this.z0) / this.step, 0), this.nz - 1.001);
    const i = Math.floor(fx), j = Math.floor(fz), u = fx - i, v = fz - j, k = j * this.nx + i, h = this.h;
    return (h[k] * (1 - u) + h[k + 1] * u) * (1 - v) + (h[k + this.nx] * (1 - u) + h[k + this.nx + 1] * u) * v;
  }
  /** 描画の三角形 ((i,j)-(i,j+1)-(i+1,j) と (i+1,j)-(i,j+1)-(i+1,j+1)) で補間した高さ。見た目の地面と 一致する */
  meshSample(x: number, z: number) {
    const fx = Math.min(Math.max((x - this.x0) / this.step, 0), this.nx - 1.001), fz = Math.min(Math.max((z - this.z0) / this.step, 0), this.nz - 1.001);
    const i = Math.floor(fx), j = Math.floor(fz), u = fx - i, v = fz - j, k = j * this.nx + i, h = this.h;
    const h00 = h[k], h10 = h[k + 1], h01 = h[k + this.nx], h11 = h[k + this.nx + 1];
    return u + v <= 1 ? h00 + u * (h10 - h00) + v * (h01 - h00) : h11 + (1 - u) * (h01 - h11) + (1 - v) * (h10 - h11);
  }
  /** 勾配 (dh/dx, dh/dz) */
  gradient(x: number, z: number, out: { gx: number; gz: number }) {
    const fx = Math.min(Math.max((x - this.x0) / this.step, 0), this.nx - 1.001), fz = Math.min(Math.max((z - this.z0) / this.step, 0), this.nz - 1.001);
    const i = Math.floor(fx), j = Math.floor(fz), u = fx - i, v = fz - j, k = j * this.nx + i, h = this.h;
    out.gx = ((h[k + 1] - h[k]) * (1 - v) + (h[k + this.nx + 1] - h[k + this.nx]) * v) / this.step;
    out.gz = ((h[k + this.nx] - h[k]) * (1 - u) + (h[k + this.nx + 1] - h[k + 1]) * u) / this.step;
    return out;
  }
}

export interface Terrain {
  hf: Heightfield;
  /** 頂点ごとの地面の種類 (Ground) */
  kind: Uint8Array;
  /** 潮見川の水面 (中心線の各点の高さ) (= water[0].levels) */
  riverLevel: number[];
  /** 水路ごとの水面など (layout.waterways と同じ順) */
  water: WaterLine[];
  /** 溜池の水面 (layout.ponds と同じ順) */
  pondLevel: number[];
  /** 整形後・切土盛土の前の地形 (トンネルの土かぶり・高架の高さの判定に使う) */
  shaped: Heightfield;
  /** 描画で穴を開ける頂点 (トンネルの坑口の奥 12 m。坑口の覆いで隠す) */
  holes: Uint8Array;
  /** 抜く格子 (擁壁の線にかかる)。格子 (i,j) は 頂点 (i,j)〜(i+1,j+1) */
  cellHole: Uint8Array;
  /** 街なかの擁壁 */
  walls: RetWall[];
  /** トンネルの上の土かぶり (描画の粗い格子でも低くしない所) */
  cover: Uint8Array;
  /** 坑口の覆いの天板の 露出しやすい 帯 (坑門の面〜奥 12 m。格子の段で 地形が 天板より低く なる所) を 地形の面で 覆う (y = 天板の高さ) */
  hoodTops: { x: number; z: number; fx: number; fz: number; y: number; w: number }[];
  stats: { ms: number; maxCut: number; maxFill: number };
}

const STEP = 4;
const BENCH = 2;
/** 川の中心線からこの距離までは道路があっても掘る (= 橋を架ける範囲) */
export const BRIDGE_R = 16;          // 路肩の外で路面と同じ高さにする幅

/**
 * 水路の形。川 (river・stream): 中央 bedHalf まで 水面下 depth、W まで 岸 (bankIn から元の地形へ)、
 * bridgeR まで 道路の下も掘る (橋)、kindR まで 地面の種類を川に。hw は 水面の半分の幅。
 * 用水路 (canal・ditch): コンクリートの台形 (底の半幅 b、上の半幅 t)、水面は 地面より minDrop 以上下、
 * 堰で step ずつ下げる。道路の下は 暗渠 (掘らない)
 */
export interface WaterSpec { hw: number; W: number; bankIn: number; bedHalf: number; depth: number; rise: number; drop: number; kindR: number; bridgeR: number; b: number; t: number; minDrop: number; step: number; apron: number }
export const WATER_SPEC: Record<WaterKind, WaterSpec> = {
  river: { hw: 15, W: 22, bankIn: 12, bedHalf: 6, depth: 1.5, rise: 2.6, drop: 3.2, kindR: 14, bridgeR: BRIDGE_R, b: 0, t: 0, minDrop: 0, step: 0, apron: 0 },
  stream: { hw: 5, W: 13, bankIn: 6.5, bedHalf: 2.5, depth: 1.0, rise: 1.8, drop: 2.2, kindR: 5.5, bridgeR: 9, b: 0, t: 0, minDrop: 0, step: 0, apron: 0 },
  canal: { hw: 1.9, W: 0, bankIn: 0, bedHalf: 0, depth: 1.0, rise: 0, drop: 0, kindR: 2.2, bridgeR: 0, b: 0.9, t: 2.6, minDrop: 0.5, step: 0.4, apron: 2.4 },
  ditch: { hw: 1.1, W: 0, bankIn: 0, bedHalf: 0, depth: 0.6, rise: 0, drop: 0, kindR: 1.5, bridgeR: 0, b: 0.5, t: 1.6, minDrop: 0.4, step: 0.4, apron: 2.4 },
};
export const isChannel = (k: WaterKind) => k === 'canal' || k === 'ditch';
/** 用水路の中で 堰を置く間隔 (平地でも 地面より 1.3 m までは下げる) [m] */
export const WEIR_EVERY = 420;
/** 用水路の縁の 水面からの高さの上限 [m] */
export const CREST_MAX = 2.2;

export interface WaterLine {
  /** 点ごとの水面。用水路は 区間 (i → i+1) の水面が levels[i] (堰で 段になる) */
  levels: number[];
  /** 用水路: 点ごとの 縁 (コンクリートの上端) の高さ */
  crest: number[];
  /** 用水路: 道路の下 (暗渠) の点 */
  under: Uint8Array;
  /** 用水路: 堰のある点 (その点で levels[i-1] → levels[i] に下がる) */
  weirs: number[];
}

/** 用水路の断面: 中心からの距離 d での コンクリート面の高さ */
export function channelSurface(sp: WaterSpec, lvl: number, crest: number, d: number) {
  const bed = lvl - sp.depth;
  if (d <= sp.b) return bed;
  if (d >= sp.t) return crest;
  return bed + (crest - bed) * (d - sp.b) / (sp.t - sp.b);
}

/** 区間 s の前後 3 区間以内に 橋・高架 (struct 2) がある */
function nearBridge(r: { n: number; struct: Uint8Array }, s: number) {
  for (let k = Math.max(0, s - 3); k <= Math.min(r.n - 1, s + 4); k++) if (r.struct[k] === 2) return true;
  return false;
}

/**
 * トンネルの山 (E5) の寸法。top = 坑口の近くの 山の高さ (覆いの天板 = 路面 + 10.5 m の 5 cm 下: 天板が 坑口の穴を 上からふさぐ)、
 * ridge = 奥の土かぶり、near = 坑口から top を保つ長さ、out = 坑門の面が 坑口 (トンネルの始まり) より 外へ出る長さ
 */
export const PORTAL_HILL = { top: 10.45, ridge: 11, near: 30, fade: 30, slope: 1.0, ridgeSlope: 0.6, out: 6 };

/** 坑口の覆いの 横の半幅 (道路: hw + 9.5、線路の坑門: 9.2) */
export function hoodHalf(r: Road) { return r.type === 'railway' ? 9.2 : r.hw + 9.5; }

interface Portal { r: Road; x: number; z: number; fx: number; fz: number; y: number }

/** 2b) トンネルの山 (base に盛る)。坑口の一覧を返す。盛った頂点は hill に印 */
function portalHill(net: RoadNetwork, base: Float32Array, hill: Uint8Array, x0: number, z0: number, nx: number, nz: number): Portal[] {
  const P = PORTAL_HILL, portals: Portal[] = [];
  for (const r of net.roads) {
    if (r.type === 'railway') continue;                      // 線路の坑門は 別 (scene.ts)
    let i = 0;
    while (i < r.n) {
      if (r.struct[i] !== 1) { i++; continue; }
      let j = i; while (j + 1 < r.n && r.struct[j + 1] === 1) j++;
      const openA = i > 0, openB = j < r.n - 1;          // 地図の端で終わる側は 坑口がない
      // y = 坑門の面 (坑口から out m 外) の 路面の高さ。覆いの天板は ここから 水平 (roadside-scene と同じ)
      const grade = (q: number) => { const jj = Math.min(r.n - 1, q + 1), kk = jj === q ? q - 1 : q; return (r.h[jj] - r.h[kk]) / (r.s[jj] - r.s[kk] || 1); };
      if (openA) portals.push({ r, x: r.x[i], z: r.z[i], fx: r.tx[i], fz: r.tz[i], y: r.h[i] - grade(i) * P.out });
      if (openB) portals.push({ r, x: r.x[j], z: r.z[j], fx: -r.tx[j], fz: -r.tz[j], y: r.h[j] + grade(j) * P.out });
      for (let s = i; s < j; s++) {
        const fromPortal = Math.min(openA ? r.s[s] - r.s[i] : Infinity, openB ? r.s[j] - r.s[s + 1] : Infinity);
        if (fromPortal > P.near + P.fade + 40) continue;
        const ax = r.x[s], az = r.z[s], bx = r.x[s + 1], bz = r.z[s + 1];
        const Wh = hoodHalf(r) + 1, Wr = r.hw + 5;
        const reach = Wh + P.ridge / P.ridgeSlope + 4;
        const i0 = Math.max(0, Math.floor((Math.min(ax, bx) - reach - x0) / STEP)), i1 = Math.min(nx - 1, Math.ceil((Math.max(ax, bx) + reach - x0) / STEP));
        const j0 = Math.max(0, Math.floor((Math.min(az, bz) - reach - z0) / STEP)), j1 = Math.min(nz - 1, Math.ceil((Math.max(az, bz) + reach - z0) / STEP));
        for (let jj = j0; jj <= j1; jj++) for (let ii = i0; ii <= i1; ii++) {
          const px = x0 + ii * STEP, pz = z0 + jj * STEP;
          const pr = segProject(px, pz, ax, az, bx, bz);
          // 坑口の面より前 (切通しの側) は 2c で
          if ((s === i && openA && pr.t <= 0) || (s + 1 === j && openB && pr.t >= 1)) continue;
          const sp = r.s[s] + (r.s[s + 1] - r.s[s]) * pr.t;
          const fp = Math.min(openA ? sp - r.s[i] : Infinity, openB ? r.s[j] - sp : Infinity);
          const u = sstep(P.near, P.near + P.fade, fp);
          const top = P.top + (P.ridge - P.top) * u, W = Wh + (Wr - Wh) * u;
          const hr = r.h[s] + (r.h[s + 1] - r.h[s]) * pr.t;
          const want = hr + top - Math.max(0, pr.d - W) / (P.slope + (P.ridgeSlope - P.slope) * u);
          const k = jj * nx + ii;
          if (want > base[k]) { base[k] = want; hill[k] = 1; }
        }
      }
      i = j + 1;
    }
  }
  return portals;
}

/**
 * 2c) 覆いの上の 段 (切土・盛土の後の h)。覆いの範囲 (坑門の面から 奥へ HOOD_DEPTH m、横 hoodHalf + 1 m) は
 * ちょうど 天板の 5 cm 下にする (山なら 削り、低ければ 盛る): 天板が 坑口の穴を 上からふさぎ、側壁も 出ない。
 * 坑門の前の 道路の切通し (舗装 + 路肩 + 2 m) は そのまま。覆いの前と横は 1:1 で 下がる (盛るだけ)
 */
export const HOOD_DEPTH = 24;
function portalBench(portals: Portal[], h: Float32Array, hill: Uint8Array, x0: number, z0: number, nx: number, nz: number) {
  const P = PORTAL_HILL;
  for (const p of portals) {
    // 段は 覆いの側壁より 1 格子 + 1 m 外まで (描画の三角形が 側壁の所で 段の高さになる)。坑門の後ろの 切通しは 舗装 + 路肩 + 2 m + 1 格子
    const r = p.r, W = hoodHalf(r) + STEP + 1, inner = r.hw + Math.max(SCALE.verge, r.sec.sidewalk) + BENCH + STEP + 1, reach = W + P.top / P.slope + 4;
    const nxr = -p.fz, nzr = p.fx, top = p.y + P.top, R = reach + HOOD_DEPTH + P.out;
    const i0 = Math.max(0, Math.floor((p.x - R - x0) / STEP)), i1 = Math.min(nx - 1, Math.ceil((p.x + R - x0) / STEP));
    const j0 = Math.max(0, Math.floor((p.z - R - z0) / STEP)), j1 = Math.min(nz - 1, Math.ceil((p.z + R - z0) / STEP));
    for (let jj = j0; jj <= j1; jj++) for (let ii = i0; ii <= i1; ii++) {
      const dx = x0 + ii * STEP - p.x, dz = z0 + jj * STEP - p.z, f = dx * p.fx + dz * p.fz, o = Math.abs(dx * nxr + dz * nzr);
      const k = jj * nx + ii;
      if (f >= -P.out && f <= HOOD_DEPTH - P.out + STEP && o <= W) {      // 奥も 1 格子 先まで (穴の縁が 段の高さに)
        if (f < 0 && o <= inner) continue;                           // 坑門の後ろの 切通し (管の中)
        h[k] = top; hill[k] = 2;
        continue;
      }
      if (f > 0 || f < -P.out - reach) continue;                     // 奥は 2b の山
      if (o <= inner) continue;
      const want = top - Math.hypot(Math.max(0, o - W), Math.max(0, -P.out - f)) / P.slope;
      if (want > h[k]) { h[k] = want; hill[k] = 2; }
    }
  }
}

/** 道路の点 i から 向き dir (点の順で ±1) に 距離 lim までにある 坑口 (トンネルの始まり)。面の位置と トンネルの奥への向き */
function portalNear(r: Road, i: number, dir: 1 | -1, lim: number) {
  for (let k = i; k >= 0 && k < r.n && Math.abs(r.s[k] - r.s[i]) <= lim; k += dir) {
    if (r.struct[k] === 1) return { x: r.x[k], z: r.z[k], fx: r.tx[k] * dir, fz: r.tz[k] * dir };
    if (r.struct[k]) return null;
  }
  return null;
}

export function buildTerrain(layout: TownLayout, net: RoadNetwork, sites?: Sites, land: Land = TOWN_LAND): Terrain {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const { x0, x1, z0, z1 } = land.bounds, naturalHeight = land.natural, coastZ = land.coastZ;
  const nx = Math.round((x1 - x0) / STEP) + 1, nz = Math.round((z1 - z0) / STEP) + 1;

  // 1) 自然地形 (8 m)
  const S8 = 8, n8x = Math.round((x1 - x0) / S8) + 1, n8z = Math.round((z1 - z0) / S8) + 1;
  const nat8 = new Float32Array(n8x * n8z);
  for (let j = 0; j < n8z; j++) for (let i = 0; i < n8x; i++) nat8[j * n8x + i] = naturalHeight(x0 + i * S8, z0 + j * S8);
  const natHF = new Heightfield(x0, z0, S8, n8x, n8z, nat8);

  // 2) 大きな整形: 道路の高さ - 自然地形 をガウスでぼかした補正場 (32 m)
  const SF = 32, nfx = Math.ceil((x1 - x0) / SF) + 1, nfz = Math.ceil((z1 - z0) / SF) + 1;
  const sw = new Float32Array(nfx * nfz), swc = new Float32Array(nfx * nfz);
  const SIG = 100, RAD = 300;
  for (const r of net.roads) {
    // 田舎道・農道は 地形なりに敷くので 大きな整形には加えない (加えると 連絡道を支える丘が 薄まる)
    if (r.type === 'rural' || r.type === 'farm') continue;
    const every = Math.max(1, Math.round(8 / (r.length / Math.max(1, r.n - 1))));
    for (let i = 0; i < r.n; i += every) {
      if (r.struct[i]) continue;       // トンネル・高架は周りの地形を動かさない
      const c = r.h[i] - natHF.sample(r.x[i], r.z[i]);
      // 擁壁の範囲の 掘割・盛土は 周りの街の高さを 動かさない (壁で受ける)
      const Z = land.walls;
      if (Z && Math.abs(c) > 1 && r.x[i] > Z.x0 && r.x[i] < Z.x1 && r.z[i] > Z.z0 && r.z[i] < Z.z1) continue;
      const ci = (r.x[i] - x0) / SF, cj = (r.z[i] - z0) / SF, rr = RAD / SF;
      for (let j = Math.max(0, Math.ceil(cj - rr)); j <= Math.min(nfz - 1, Math.floor(cj + rr)); j++)
        for (let k = Math.max(0, Math.ceil(ci - rr)); k <= Math.min(nfx - 1, Math.floor(ci + rr)); k++) {
          const d2 = ((k - ci) ** 2 + (j - cj) ** 2) * SF * SF;
          if (d2 > RAD * RAD) continue;
          const w = Math.exp(-d2 / (2 * SIG * SIG));
          sw[j * nfx + k] += w; swc[j * nfx + k] += w * c;
        }
    }
  }
  const field = new Float32Array(nfx * nfz);
  for (let k = 0; k < field.length; k++) field[k] = swc[k] / (sw[k] + 2);
  const fieldHF = new Heightfield(x0, z0, SF, nfx, nfz, field);

  const base = new Float32Array(nx * nz);
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    const x = x0 + i * STEP, z = z0 + j * STEP;
    const n = natHF.sample(x, z);
    // 海の中は整形しない (海岸線を保つ)
    base[j * nx + i] = n < 0 ? n : Math.max(n < 0.5 ? n : 0.5, n + fieldHF.sample(x, z));
  }

  // 2b) トンネルの山 (E5): 大きな整形で 山が削られても、坑口の覆い (幅 hw + 9.5 m・高さ 11 m・奥行き 24 m) と 管が 地面に埋まるように
  //     坑口の近くは 路面 + PORTAL_HILL.top、奥は 路面 + PORTAL_HILL.ridge まで盛る (横は 1:1 の斜面で 元の地面へ)。
  //     坑口の前は 円く下がり、そこは 3) の切土が 道路の切通しにする
  const hill = new Uint8Array(nx * nz);
  const portals = portalHill(net, base, hill, x0, z0, nx, nz);

  // 擁壁 (街なか): 区間の左右ごとの 壁の線の位置 (0 = 壁なし)
  const walls: RetWall[] = land.walls ? planWalls(net, new Heightfield(x0, z0, STEP, nx, nz, base), land.walls) : [];
  const wallW = new Map<number, Float32Array>();
  for (const w of walls) {
    let a = wallW.get(w.road.index); if (!a) { a = new Float32Array(w.road.n * 2); wallW.set(w.road.index, a); }
    for (let s = w.i0; s < w.i1; s++) a[s * 2 + (w.side > 0 ? 1 : 0)] = w.W;
  }

  // 3) 切土・盛土: 頂点ごとに「いちばん強く効く道路」を選ぶ
  const wv = new Float32Array(nx * nz).fill(1), tv = new Float32Array(nx * nz), rv = new Int8Array(nx * nz).fill(-1), ri = new Int16Array(nx * nz).fill(-1), dv = new Float32Array(nx * nz).fill(1e9);
  const kind = new Uint8Array(nx * nz);
  let maxCut = 0, maxFill = 0;
  const sortedRoads = [...net.roads].sort((a, b) => b.rank - a.rank);
  for (const r of sortedRoads) {
    const inner = r.hw + Math.max(SCALE.verge, r.sec.sidewalk) + BENCH;
    for (let s = 0; s < r.n - 1; s++) {
      if (r.struct[s] && r.struct[s + 1]) continue;   // トンネル・高架の下は造成しない
      const ax = r.x[s], az = r.z[s], bx = r.x[s + 1], bz = r.z[s + 1];
      // 法面の長さ: 路面と周りの地形の差 × 1.5 (上限 50 m)
      const mx = (ax + bx) / 2, mz = (az + bz) / 2, nxr = -r.tz[s], nzr = r.tx[s], he = r.h[s];
      let dh = 0;
      for (const o of [-1, 1]) {
        const px = mx + nxr * o * (inner + 12), pz = mz + nzr * o * (inner + 12);
        const fi = Math.round((px - x0) / STEP), fj = Math.round((pz - z0) / STEP);
        if (fi >= 0 && fj >= 0 && fi < nx && fj < nz) dh = Math.max(dh, Math.abs(base[fj * nx + fi] - he));
      }
      const L = Math.min(50, Math.max(4, dh * 1.5)), R = inner + L;
      // 前後 (R + 4 m まで) の 坑口: 面の位置と トンネルの奥への向き
      const pa = portalNear(r, s, -1, R + 4), pb = portalNear(r, s + 1, 1, R + 4);
      const i0 = Math.max(0, Math.floor((Math.min(ax, bx) - R - x0) / STEP)), i1 = Math.min(nx - 1, Math.ceil((Math.max(ax, bx) + R - x0) / STEP));
      const j0 = Math.max(0, Math.floor((Math.min(az, bz) - R - z0) / STEP)), j1 = Math.min(nz - 1, Math.ceil((Math.max(az, bz) + R - z0) / STEP));
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const x = x0 + i * STEP, z = z0 + j * STEP;
        const pr = segProject(x, z, ax, az, bx, bz);
        if (pr.d > R) continue;
        // 橋・高架の近くの区間は 端より先 (端の点のまわりの円) を 前後の区間に任せる。
        // 任せないと 橋の手前の区間の 端の円が 橋の下 (下を通る道路の歩道・車線) を 橋の高さまで埋める
        // 坑口の面より トンネルの側は 削らない: トンネルの山 (2b) を 坑口の面まで残す
        if (pa && (x - pa.x) * pa.fx + (z - pa.z) * pa.fz > 0) continue;
        if (pb && (x - pb.x) * pb.fx + (z - pb.z) * pb.fz > 0) continue;
        if ((pr.t <= 0 || pr.t >= 1) && nearBridge(r, s)) {
          const dir = pr.t <= 0 ? -1 : 1;
          let owned = false;
          for (let q = s + dir, k2 = 0; q >= 0 && q < r.n - 1 && k2 < 8; q += dir, k2++) {
            const l2 = (r.x[q + 1] - r.x[q]) ** 2 + (r.z[q + 1] - r.z[q]) ** 2 || 1;
            const tq = ((x - r.x[q]) * (r.x[q + 1] - r.x[q]) + (z - r.z[q]) * (r.z[q + 1] - r.z[q])) / l2;
            if (tq >= 0 && tq <= 1) { owned = true; break; }
            if (dir < 0 ? tq > 1 : tq < 0) break;      // 曲がりの外側のすき間 (どの区間の帯にも入らない) は 自分で
          }
          if (owned) continue;
        }
        const off = pr.side * pr.d;
        const hr = r.surfaceH(s, pr.t, off);
        const ww = wallW.get(r.index)?.[s * 2 + (off > 0 ? 1 : 0)] ?? 0;
        if (ww > 0 && pr.d > ww) continue;                   // 擁壁の外: 法面を作らない (街の高さのまま)
        let w: number, tgt: number;
        if (pr.d <= r.hw) { w = -1e-3; tgt = hr - 0.3; }      // 舗装の下 (路面メッシュより少し下)。他の道路の路肩より優先
        else if (ww > 0) { w = 0; tgt = hr; }                 // 擁壁の内: 路面の高さ
        else { w = sstep(0, L, pr.d - inner); tgt = hr; }
        const k = j * nx + i;
        // 最も強く効く道路 (同じ強さなら順位の高い道路、さらに同じなら近い区間)
        if (w < wv[k] - 1e-6 || (w <= wv[k] + 1e-6 && (r.rank > rv[k] || (r.rank === rv[k] && pr.d < dv[k])))) { wv[k] = w; tv[k] = tgt; rv[k] = r.rank; dv[k] = pr.d; ri[k] = r.index; }
      }
    }
  }
  // 3b) 平らな場所 (PA・駐車場・ヤード・岸壁): 中は路面の 0.3 m 下、外は 1:1.5 の法面 (岸壁の辺は法面なし)
  if (sites) for (const p of sites.pads) {
    if (p.standalone) continue;
    let dh = 0;
    for (const [x, z] of p.poly) dh = Math.max(dh, Math.abs(natHF.sample(x, z) - padH(p, x, z)));
    const L = Math.min(50, Math.max(4, dh * 1.5)), R = L + BENCH;
    const b = p.bbox;
    const i0 = Math.max(0, Math.floor((b[0] - R - x0) / STEP)), i1 = Math.min(nx - 1, Math.ceil((b[2] + R - x0) / STEP));
    const j0 = Math.max(0, Math.floor((b[1] - R - z0) / STEP)), j1 = Math.min(nz - 1, Math.ceil((b[3] + R - z0) / STEP));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const x = x0 + i * STEP, z = z0 + j * STEP, k = j * nx + i;
      const inside = inPoly(p.poly, x, z);
      let w: number;
      if (inside) w = -2e-3;
      else {
        const e = polyEdgeDist(p.poly, x, z);
        if (e.d > R || p.quay.includes(e.edge)) continue;
        w = sstep(0, L, e.d - BENCH);
      }
      const tgt = padH(p, x, z) - (inside ? 0.3 : 0);
      if (w < wv[k] - 1e-6) { wv[k] = w; tv[k] = tgt; rv[k] = 100; dv[k] = 0; }
    }
  }

  const h = new Float32Array(nx * nz);
  for (let k = 0; k < h.length; k++) {
    h[k] = wv[k] < 1 ? tv[k] + (base[k] - tv[k]) * Math.max(0, wv[k]) : base[k];
    if (wv[k] <= 0) {
      const d = h[k] - base[k];
      if (d > maxFill) maxFill = d; if (-d > maxCut) maxCut = -d;
    }
  }
  portalBench(portals, h, hill, x0, z0, nx, nz);

  // 3c) トンネルの上は天井 (路面 + 7.5 m) より 2 m 以上の土かぶり、高架の下は床版の下 (路面 − 2.5 m) より 1.5 m 以上あける
  const cover = new Uint8Array(nx * nz);
  for (const r of net.roads) for (let s = 0; s < r.n - 1; s++) {
    const st = r.struct[s];
    if (!st || !r.struct[s + 1]) continue;
    const R = r.hw + (st === 1 ? 4 : 6);
    const ax = r.x[s], az = r.z[s], bx = r.x[s + 1], bz = r.z[s + 1];
    const i0 = Math.max(0, Math.floor((Math.min(ax, bx) - R - x0) / STEP)), i1 = Math.min(nx - 1, Math.ceil((Math.max(ax, bx) + R - x0) / STEP));
    const j0 = Math.max(0, Math.floor((Math.min(az, bz) - R - z0) / STEP)), j1 = Math.min(nz - 1, Math.ceil((Math.max(az, bz) + R - z0) / STEP));
    // 区間の端の外 (坑口・橋台の先) には広げない
    const open0 = s === 0 || r.struct[s - 1] !== st, open1 = s + 2 >= r.n || r.struct[s + 2] !== st;
    const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz || 1;
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const px = x0 + i * STEP, pz = z0 + j * STEP;
      const tr = ((px - ax) * dx + (pz - az) * dz) / l2;
      if (tr < (open0 ? 0 : -0.25) || tr > (open1 ? 1 : 1.25)) continue;
      const pr = segProject(px, pz, ax, az, bx, bz);
      if (pr.d > R) continue;
      const k = j * nx + i, hr = r.h[s] + (r.h[s + 1] - r.h[s]) * pr.t;
      if (st === 1) { if (hill[k] !== 2) h[k] = Math.max(h[k], hr + 9.5); cover[k] = 1; }      // 坑口の覆いの上 (段) は 覆いが 管をふさぐ
      else if (wv[k] >= 0 || ri[k] === r.index) h[k] = Math.min(h[k], hr - 4.0);      // 下を通る他の道路の舗装 (造成済み) はそのまま
    }
  }

  // トンネルの山は 遠景 (粗い格子) でも 周りの最低値にしない (覆いが 山から出ないように)。道路の法面に かかった所は 除く
  for (let k = 0; k < cover.length; k++) if (hill[k] === 2 || (hill[k] === 1 && wv[k] >= 1)) cover[k] = 1;

  // 3d) 坑口の穴: 坑口から内側 12 m の舗装 + 3.5 m の範囲 (描画で 1 格子ぶん広がる分は坑門と覆いが隠す)
  const holes = new Uint8Array(nx * nz);
  for (const r of net.roads) for (let i = 1; i < r.n; i++) {
    const a = r.struct[i - 1] === 1, b = r.struct[i] === 1;
    if (a === b) continue;
    const pi = b ? i : i - 1, dir = b ? 1 : -1;      // 坑口の点と、トンネルの奥への向き (点の順で)
    const fx = r.tx[pi] * dir, fz = r.tz[pi] * dir, nxr = -r.tz[pi], nzr = r.tx[pi], W = r.hw + 3.5;
    const cx = r.x[pi], cz = r.z[pi], Rr = Math.hypot(W, 14);
    for (let j = Math.max(0, Math.floor((cz - Rr - z0) / STEP)); j <= Math.min(nz - 1, Math.ceil((cz + Rr - z0) / STEP)); j++)
      for (let ii = Math.max(0, Math.floor((cx - Rr - x0) / STEP)); ii <= Math.min(nx - 1, Math.ceil((cx + Rr - x0) / STEP)); ii++) {
        const dx = x0 + ii * STEP - cx, dz = z0 + j * STEP - cz, f = dx * fx + dz * fz, o = dx * nxr + dz * nzr;
        if (f >= 0 && f <= 12 && Math.abs(o) <= W) holes[j * nx + ii] = 1;
      }
  }

  // 3e) 擁壁の線にかかる格子を抜く (壁と 両側の帯が ふさぐ)。格子 (i,j) = 頂点 (i,j)〜(i+1,j+1)
  const cellHole = new Uint8Array(nx * nz);
  for (const w of walls) for (let k = 0; k + 1 < w.pts.length; k++) {
    const a = w.pts[k], b = w.pts[k + 1], dx = b.x - a.x, dz = b.z - a.z, l = Math.hypot(dx, dz) || 1;
    const ux = dx / l, uz = dz / l, nxw = -uz, nzw = ux;
    const i0 = Math.max(0, Math.floor((Math.min(a.x, b.x) - x0) / STEP) - 1), i1 = Math.min(nx - 2, Math.ceil((Math.max(a.x, b.x) - x0) / STEP));
    const j0 = Math.max(0, Math.floor((Math.min(a.z, b.z) - z0) / STEP) - 1), j1 = Math.min(nz - 2, Math.ceil((Math.max(a.z, b.z) - z0) / STEP));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const cx = x0 + (i + 0.5) * STEP - a.x, cz = z0 + (j + 0.5) * STEP - a.z, u = cx * ux + cz * uz;
      if (u < (k === 0 ? 0 : -2.9) || u > l + (k + 2 === w.pts.length ? 0 : 2.9)) continue;
      let mn = Infinity, mx = -Infinity;
      for (const [di, dj] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
        const d = (x0 + (i + di) * STEP - a.x) * nxw + (z0 + (j + dj) * STEP - a.z) * nzw;
        mn = Math.min(mn, d); mx = Math.max(mx, d);
      }
      if (mn <= 0.01 && mx >= -0.01) cellHole[j * nx + i] = 1;
    }
  }

  // 4) 川・用水路: 水面は下流ほど低く、水路は道路の盛土がない所だけ掘る (川は橋の下も掘る)
  const water: WaterLine[] = [];
  const byId = new Map<string, number>();
  const curHF = new Heightfield(x0, z0, STEP, nx, nz, h.slice());   // 水路を掘る前の地面
  const levelAt = (l: WaterLink) => water[byId.get(l.id)!].levels[l.k];
  for (const ww of layout.waterways) {
    const R = ww.pts, sp = WATER_SPEC[ww.kind];
    byId.set(ww.id, water.length);
    const line: WaterLine = { levels: [], crest: [], under: new Uint8Array(R.length), weirs: [] };
    water.push(line);
    const lev = line.levels;
    if (!isChannel(ww.kind)) {
      let lv = ww.from ? levelAt(ww.from) : Infinity;
      for (let i = 0; i < R.length; i++) {
        // 堤防の内側: 地面より drop 低い (橋の下に余裕)。潮見川は 自然の地形、ほかは 整形後の地面で
        const g = ww.kind === 'river' ? natHF.sample(R[i][0], R[i][1]) : curHF.sample(R[i][0], R[i][1]);
        lv = Math.min(lv, g - sp.drop);
        if (ww.kind !== 'river' && i > 0 && i < R.length - 1) {
          // 山腹を斜めに下る所: 低い側の岸 (掘る幅の外) より 0.6 m 下 (あふれない)
          let tx = R[i + 1][0] - R[i - 1][0], tz = R[i + 1][1] - R[i - 1][1]; const l = Math.hypot(tx, tz) || 1; tx /= l; tz /= l;
          for (const sd of [-1, 1]) lv = Math.min(lv, curHF.sample(R[i][0] + tz * sd * sp.W, R[i][1] - tx * sd * sp.W) - 0.6);
        }
        lev.push(Math.max(-0.2, lv));
      }
      // 橋の下は床版から 1 m 以上空ける: 渡る道路の高さで水位を抑え、上流は急流 (15%) でつなぐ
      const cum = [0]; for (let i = 1; i < R.length; i++) cum.push(cum[i - 1] + Math.hypot(R[i][0] - R[i - 1][0], R[i][1] - R[i - 1][1]));
      let bx0 = Infinity, bx1 = -Infinity, bz0 = Infinity, bz1 = -Infinity;
      for (const p of R) { bx0 = Math.min(bx0, p[0]); bx1 = Math.max(bx1, p[0]); bz0 = Math.min(bz0, p[1]); bz1 = Math.max(bz1, p[1]); }
      for (const r of net.roads) for (let i = 0; i < r.n; i++) {
        if (r.x[i] < bx0 - sp.bridgeR || r.x[i] > bx1 + sp.bridgeR || r.z[i] < bz0 - sp.bridgeR || r.z[i] > bz1 + sp.bridgeR) continue;
        let best = Infinity, bk = -1;
        for (let k = 0; k < R.length; k++) { const d = (R[k][0] - r.x[i]) ** 2 + (R[k][1] - r.z[i]) ** 2; if (d < best) { best = d; bk = k; } }
        if (best > sp.bridgeR * sp.bridgeR) continue;
        const cap = r.h[i] - SCALE.bridge.deck - 1.0;
        for (let k = 0; k < R.length; k++) lev[k] = Math.min(lev[k], k >= bk ? cap : cap + 0.15 * (cum[bk] - cum[k]));
      }
      // 合流: 流れ込む先の水面より低くならない
      if (ww.into) { const tl = levelAt(ww.into); for (let k = 0; k < R.length; k++) lev[k] = Math.max(lev[k], tl); }
      for (let s = 0; s < R.length - 1; s++) {
        const ax = R[s][0], az = R[s][1], bx = R[s + 1][0], bz = R[s + 1][1], W = sp.W;
        const i0 = Math.max(0, Math.floor((Math.min(ax, bx) - W - x0) / STEP)), i1 = Math.min(nx - 1, Math.ceil((Math.max(ax, bx) + W - x0) / STEP));
        const j0 = Math.max(0, Math.floor((Math.min(az, bz) - W - z0) / STEP)), j1 = Math.min(nz - 1, Math.ceil((Math.max(az, bz) + W - z0) / STEP));
        for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
          const k = j * nx + i, pr = segProject(x0 + i * STEP, z0 + j * STEP, ax, az, bx, bz);
          if (pr.d > W) continue;
          const lvl = lev[s] + (lev[s + 1] - lev[s]) * pr.t;
          const bed = lvl - sp.depth + sp.rise * sstep(sp.bedHalf, W, pr.d);   // 中央は水面下 depth
          const want = Math.min(h[k], bed + (base[k] - bed) * sstep(sp.bankIn, W, pr.d));
          // 道路の盛土・切土の範囲は掘らない。ただし川の中央 (bridgeR 以内) は道路の下も掘る → 橋になる
          const k2 = Math.max(wv[k], 1 - sstep(sp.bridgeR - 3, sp.bridgeR, pr.d));
          h[k] = h[k] + (want - h[k]) * k2;
          if (pr.d < sp.kindR && k2 > 0.5) kind[k] = Ground.River;
        }
      }
      continue;
    }
    // 用水路: 縁は 両岸の低い方の地面。水面は 縁より minDrop 以上下を、堰で step ずつ下げる
    const wvAt = (x: number, z: number) => { const i = Math.round((x - x0) / STEP), j = Math.round((z - z0) / STEP); return i < 0 || j < 0 || i >= nx || j >= nz ? 1 : wv[j * nx + i]; };
    const Rt = sp.t + sp.apron + 1;
    let lv = ww.from ? levelAt(ww.from) - 0.1 : Infinity, run = 0;
    const tl = ww.into ? levelAt(ww.into) : -Infinity;
    for (let i = 0; i < R.length; i++) {
      const a = R[Math.max(0, i - 1)], c = R[Math.min(R.length - 1, i + 1)];
      let tx = c[0] - a[0], tz = c[1] - a[1]; const l = Math.hypot(tx, tz) || 1; tx /= l; tz /= l;
      const x = R[i][0], z = R[i][1];
      // 暗渠: 道路の盛土の中、または 道路の舗装から コンクリートと管理道の幅以内 (細い農道が 点の間に落ちないよう 距離で見る)
      let under = wvAt(x, z) < 0.5 ? 1 : 0;
      if (!under) net.forEachNear(x, z, net.maxHw + sp.t + sp.apron + 2, (o, k, _t, d) => {
        if (o.type !== 'railway' && d < o.hw + sp.t + sp.apron + 0.5 && Math.abs(o.h[k] - curHF.sample(x, z)) < 4) under = 1;
      });
      line.under[i] = under;
      const g = under ? line.crest[i - 1] ?? curHF.sample(x, z) : Math.min(curHF.sample(x, z), curHF.sample(x + tz * Rt, z - tx * Rt), curHF.sample(x - tz * Rt, z + tx * Rt));
      if (i) run += Math.hypot(x - R[i - 1][0], z - R[i - 1][1]);
      const prev = lv;
      if (lv > g - sp.minDrop) lv -= sp.step * Math.ceil((lv - (g - sp.minDrop)) / sp.step - 1e-6);
      else if (run > WEIR_EVERY && lv - sp.step >= g - 1.5 && lv - sp.step >= tl && !under) lv -= sp.step;
      if (lv < tl) lv = tl;
      if (i && lv < prev - 1e-6) { line.weirs.push(i); run = 0; }
      lev.push(lv);
      // 縁は 水面から 高くても CREST_MAX まで (その上は 土の法面 1:1.5)
      line.crest.push(under ? g : Math.min(g, lv + CREST_MAX));
    }
    // 掘る: コンクリートと管理道 (縁の外 apron) の下は 少し下げる (4 m 格子で 面から出ないよう、上の半幅 + 2.5 m まで底より下)
    for (let s = 0; s < R.length - 1; s++) {
      if (line.under[s] && line.under[s + 1]) continue;
      const ax = R[s][0], az = R[s][1], bx = R[s + 1][0], bz = R[s + 1][1], W0 = sp.t + Math.max(2.5, sp.apron), W = W0 + 18;
      const i0 = Math.max(0, Math.floor((Math.min(ax, bx) - W - x0) / STEP)), i1 = Math.min(nx - 1, Math.ceil((Math.max(ax, bx) + W - x0) / STEP));
      const j0 = Math.max(0, Math.floor((Math.min(az, bz) - W - z0) / STEP)), j1 = Math.min(nz - 1, Math.ceil((Math.max(az, bz) + W - z0) / STEP));
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const k = j * nx + i, pr = segProject(x0 + i * STEP, z0 + j * STEP, ax, az, bx, bz);
        if (pr.d > W || wv[k] < 0.5) continue;
        const crest = line.crest[s] + (line.crest[s + 1] - line.crest[s]) * pr.t;
        const want = pr.d <= W0 ? Math.min(lev[s], lev[s + 1]) - sp.depth - 0.35 : crest - 0.25 + (pr.d - W0) / 1.5;
        h[k] = Math.min(h[k], want);
        if (pr.d < sp.kindR) kind[k] = Ground.River;
      }
    }
  }
  // 溜池: 楕円。水面は 流れ込む用水の終わりと 地面 −0.8 m の低い方。底は 水面下 2 m、岸は ゆるく
  const pondLevel: number[] = [];
  for (const p of layout.ponds) {
    const fl = water[byId.get(p.from)!].levels, g = curHF.sample(p.x, p.z);
    const lvl = Math.min(fl[fl.length - 1], g - 0.8);
    pondLevel.push(lvl);
    const c = Math.cos(p.rot), sn = Math.sin(p.rot), Rm = Math.max(p.rx, p.rz) * 1.3;
    for (let j = Math.max(0, Math.floor((p.z - Rm - z0) / STEP)); j <= Math.min(nz - 1, Math.ceil((p.z + Rm - z0) / STEP)); j++)
      for (let i = Math.max(0, Math.floor((p.x - Rm - x0) / STEP)); i <= Math.min(nx - 1, Math.ceil((p.x + Rm - x0) / STEP)); i++) {
        const k = j * nx + i, rho = pondRho(p, x0 + i * STEP, z0 + j * STEP, c, sn);
        if (rho > 1.3 || wv[k] < 0.5) continue;
        const bed = lvl - 2 + 1.6 * sstep(0.55, 1.0, rho);
        h[k] = Math.min(h[k], bed + (h[k] - bed) * sstep(1.0, 1.3, rho));
        if (rho < 0.97) kind[k] = Ground.River;
      }
  }
  const riverLevel = water[0]?.levels ?? [];

  // 5) 地面の種類
  const T = layout.town;
  const lotMask = new Uint8Array(nx * nz);
  for (const l of layout.lots) {
    for (let j = Math.ceil((l.z - z0) / STEP); j <= Math.floor((l.z + l.d - z0) / STEP); j++)
      for (let i = Math.ceil((l.x - x0) / STEP); i <= Math.floor((l.x + l.w - x0) / STEP); i++) if (i >= 0 && j >= 0 && i < nx && j < nz) lotMask[j * nx + i] = 1;
  }
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    const k = j * nx + i, x = x0 + i * STEP, z = z0 + j * STEP;
    if (kind[k] === Ground.River) continue;
    if (h[k] < -0.2) { kind[k] = Ground.Sea; continue; }
    if (wv[k] <= 0) { kind[k] = rv[k] === 100 ? Ground.Lot : Ground.Verge; continue; }
    if (lotMask[k] && x > T.x0 && x < T.x1 && z > T.z0 && z < T.z1) { kind[k] = Ground.Lot; continue; }
    if (z - coastZ(x) < 75 && h[k] < 7) { kind[k] = Ground.Sand; continue; }
    const gx = (h[j * nx + Math.min(nx - 1, i + 1)] - h[j * nx + Math.max(0, i - 1)]) / (2 * STEP);
    const gz = (h[Math.min(nz - 1, j + 1) * nx + i] - h[Math.max(0, j - 1) * nx + i]) / (2 * STEP);
    kind[k] = Math.hypot(gx, gz) > 0.85 ? Ground.Rock : Ground.Grass;
  }

  const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  return { hf: new Heightfield(x0, z0, STEP, nx, nz, h), shaped: new Heightfield(x0, z0, STEP, nx, nz, base), holes, cellHole, walls, cover, hoodTops: portals.map((p) => ({ x: p.x, z: p.z, fx: p.fx, fz: p.fz, y: p.y + PORTAL_HILL.top - 0.02, w: hoodHalf(p.r) })), kind, riverLevel, water, pondLevel, stats: { ms: t1 - t0, maxCut, maxFill } };
}

/** 溜池の楕円の中での 正規化した半径 (1 = 水際) */
export function pondRho(p: Pond, x: number, z: number, c = Math.cos(p.rot), s = Math.sin(p.rot)) {
  const dx = x - p.x, dz = z - p.z, u = dx * c + dz * s, v = -dx * s + dz * c;
  return Math.hypot(u / p.rx, v / p.rz);
}
