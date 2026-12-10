/**
 * 敷地の造成 (D4): 坂の敷地を 平らな段 (雛壇) にする。
 *
 *   ┌─家─┐              段の高さ = 段の範囲の いちばん高い地面 (+ 少し)。切らずに 盛るだけなので 1 階が 埋まらない
 *  ▁▁┃▔▔▔▔▔▔▔┃▁▁         低い側は 石積みの壁 (下は 地面より 0.3 m 埋める)、天端は コンクリートの笠石
 *    ┃ 石積み ┃▁▁▁▁
 *
 * 段の範囲は 建物の外形を 1.5 m まで広げたもの。隣の建物とは すき間の半分まで、路地・駐車場・校庭には かからず、
 * 道路 (歩道) からは 0.8 m 離す (歩道のない街路の 電柱にも かからない)。段の中の 地面の差が 0.3 m 以下の敷地は 造成しない (いまのまま)。
 * 地形 (高さの格子) は 変えない: 段の上面と 壁が 下の地面を 隠す。車は 段の外形に当たる (建物の当たり判定の かわり)。
 * THREE を使わない (地形・当たり判定・検査からも使う)。
 */
import type { Heightfield } from '../terrain';
import { segProject } from '../geom';
import type { Lot } from './layout';

export const TERRACE = {
  /** 段の中の 地面の差が これより大きい敷地を 造成する */
  minRelief: 0.3,
  /** 建物の外形から 広げる幅 (上限) */
  margin: 1.5,
  /** 道路 (歩道の外縁) からの 離れ */
  roadClear: 0.8,
  /** 段の上面 = いちばん高い地面 + これ (地面と ちらつかない) */
  lift: 0.08,
  /** 壁の下端 = 区間の いちばん低い地面 − これ */
  bury: 0.3,
  /** これより低い壁の区間は 描かない */
  minWall: 0.06,
};

/** 石積みの壁の 1 区間 (a → b、外から見て 左 → 右)。下端は a の ya から b の yb へ まっすぐ (間の地面より下) */
export interface TerraceWall { ax: number; az: number; bx: number; bz: number; ya: number; yb: number }
/** 道路の区間 (中心線 a → b)。W = 中心線から 段を置けない所の端まで */
export interface RoadSeg { ax: number; az: number; bx: number; bz: number; W: number }
export interface Terrace {
  x0: number; z0: number; x1: number; z1: number;
  /** 段の上面の高さ (= 1 階の床) */
  y: number;
  /** 段の中の 元の地面の いちばん低い所 */
  lo: number;
  walls: TerraceWall[];
}

/** 長方形の中の 地面 (描画の三角形) の 最低・最高。外周 0.5 m おき + 内側の格子点 */
export function rectRange(hf: Heightfield, x0: number, z0: number, x1: number, z1: number) {
  let lo = Infinity, hi = -Infinity;
  const see = (x: number, z: number) => { const g = hf.meshSample(x, z); if (g < lo) lo = g; if (g > hi) hi = g; };
  const nx = Math.max(1, Math.ceil((x1 - x0) / 0.5)), nz = Math.max(1, Math.ceil((z1 - z0) / 0.5));
  for (let i = 0; i <= nx; i++) { const x = x0 + (x1 - x0) * i / nx; see(x, z0); see(x, z1); }
  for (let j = 1; j < nz; j++) { const z = z0 + (z1 - z0) * j / nz; see(x0, z); see(x1, z); }
  const st = hf.step;
  for (let x = Math.ceil((x0 - hf.x0) / st) * st + hf.x0; x < x1; x += st) for (let z = Math.ceil((z0 - hf.z0) / st) * st + hf.z0; z < z1; z += st) see(x, z);
  return { lo, hi };
}

/** 長方形にかかる 格子の頂点の 高さの幅 (描画の地面の 最高 − 最低 の 上限) */
function vertexRange(hf: Heightfield, x0: number, z0: number, x1: number, z1: number) {
  const st = hf.step, i0 = Math.max(0, Math.floor((x0 - hf.x0) / st)), i1 = Math.min(hf.nx - 1, Math.ceil((x1 - hf.x0) / st));
  const j0 = Math.max(0, Math.floor((z0 - hf.z0) / st)), j1 = Math.min(hf.nz - 1, Math.ceil((z1 - hf.z0) / st));
  let lo = Infinity, hi = -Infinity;
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) { const v = hf.h[j * hf.nx + i]; if (v < lo) lo = v; if (v > hi) hi = v; }
  return hi - lo;
}

/**
 * 建物の敷地ごとの段。near(x, z, rad) = その円の中の 道路の区間 (W = 中心線から 歩道の外縁 + 離れ まで)。
 * 超高層・路地・駐車場・校庭は 造成しない
 */
export function planTerraces(lots: Lot[], hf: Heightfield, near: (x: number, z: number, rad: number) => RoadSeg[]): Map<Lot, Terrace> {
  const out = new Map<Lot, Terrace>();
  // 近くの敷地を引く格子 (30 m)
  const G = 30, grid = new Map<string, Lot[]>();
  for (const l of lots) for (let gx = Math.floor(l.x / G); gx <= Math.floor((l.x + l.w) / G); gx++) for (let gz = Math.floor(l.z / G); gz <= Math.floor((l.z + l.d) / G); gz++) {
    const k = gx + ',' + gz; let a = grid.get(k); if (!a) grid.set(k, a = []); a.push(l);
  }
  const M = TERRACE.margin;
  for (const l of lots) {
    if (l.use || l.tower) continue;
    const x0 = l.x, z0 = l.z, x1 = l.x + l.w, z1 = l.z + l.d;
    // 先に 建物の外形 + 最大の広げ幅にかかる 格子の頂点で 地面の差を見る (描画の三角形は 頂点の間なので これで足りる)。平らなら 何もしない
    if (vertexRange(hf, x0 - M, z0 - M, x1 + M, z1 + M) <= TERRACE.minRelief) continue;
    // 辺ごとの 広げ幅: [西, 東, 南 (z0), 北 (z1)]
    const m = [M, M, M, M];
    const seen = new Set<Lot>();
    for (let gx = Math.floor((x0 - M - 1) / G); gx <= Math.floor((x1 + M + 1) / G); gx++) for (let gz = Math.floor((z0 - M - 1) / G); gz <= Math.floor((z1 + M + 1) / G); gz++) for (const o of grid.get(gx + ',' + gz) ?? []) {
      if (o === l || seen.has(o)) continue;
      seen.add(o);
      const ox0 = o.x, oz0 = o.z, ox1 = o.x + o.w, oz1 = o.z + o.d;
      // 相手が 造成するかもしれない敷地なら すき間の半分、路地・駐車場・校庭なら すき間まで
      const share = o.use ? 1 : 0.5;
      const zOver = oz1 > z0 - M && oz0 < z1 + M, xOver = ox1 > x0 - M && ox0 < x1 + M;
      if (zOver && ox1 <= x0 + 1e-6) m[0] = Math.min(m[0], (x0 - ox1) * share - 0.05);
      if (zOver && ox0 >= x1 - 1e-6) m[1] = Math.min(m[1], (ox0 - x1) * share - 0.05);
      if (xOver && oz1 <= z0 + 1e-6) m[2] = Math.min(m[2], (z0 - oz1) * share - 0.05);
      if (xOver && oz0 >= z1 - 1e-6) m[3] = Math.min(m[3], (oz0 - z1) * share - 0.05);
    }
    for (let k = 0; k < 4; k++) m[k] = Math.max(0, m[k]);
    // 道路から 離す: 辺ごとに 広げた帯だけを見て、かかれば その辺は 広げない
    const segs = near((x0 + x1) / 2, (z0 + z1) / 2, Math.hypot(x1 - x0, z1 - z0) / 2 + M + 2);
    if (segs.length) {
      // 広げた帯の 外の縁 (と 両端) を 1 m おきに見て、どれかの道路の W の内なら その辺は 広げない
      const edge = [[x0 - m[0], z0 - m[2], x0 - m[0], z1 + m[3]], [x1 + m[1], z0 - m[2], x1 + m[1], z1 + m[3]], [x0 - m[0], z0 - m[2], x1 + m[1], z0 - m[2]], [x0 - m[0], z1 + m[3], x1 + m[1], z1 + m[3]]];
      for (let k = 0; k < 4; k++) {
        if (m[k] <= 0) continue;
        const [ax, az, bx, bz] = edge[k], n = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az)));
        let hit = false;
        for (let u = 0; u <= n && !hit; u++) {
          const px = ax + (bx - ax) * u / n, pz = az + (bz - az) * u / n;
          for (const g of segs) if (segProject(px, pz, g.ax, g.az, g.bx, g.bz).d < g.W) { hit = true; break; }
        }
        if (hit) m[k] = 0;
      }
    }
    const X0 = x0 - m[0], X1 = x1 + m[1], Z0 = z0 - m[2], Z1 = z1 + m[3];
    const { lo, hi } = rectRange(hf, X0, Z0, X1, Z1);
    if (hi - lo <= TERRACE.minRelief) continue;
    const y = hi + TERRACE.lift;
    // 壁: 外から見て 左 → 右 (建物の壁と 同じ向き)。下端は 両端の地面を結ぶ線を、間の地面より 下まで下げる。
    // 下げる量が 0.4 m を超える区間は 半分に分ける (長い壁を 1 枚にして 三角形を減らす)
    const walls: TerraceWall[] = [];
    const C = [[X0, Z0], [X0, Z1], [X1, Z1], [X1, Z0]];
    const wall = (ax: number, az: number, bx: number, bz: number, ga: number, gb: number, depth: number) => {
      const len = Math.hypot(bx - ax, bz - az), q = Math.max(2, Math.ceil(len / 0.5));
      let under = 0, mn = Math.min(ga, gb);
      for (let u = 1; u < q; u++) {
        const t = u / q, g = hf.meshSample(ax + (bx - ax) * t, az + (bz - az) * t);
        under = Math.max(under, ga + (gb - ga) * t - g); mn = Math.min(mn, g);
      }
      if (under > 0.4 && len > 2.5 && depth < 4) {
        const mxp = (ax + bx) / 2, mzp = (az + bz) / 2, gm = hf.meshSample(mxp, mzp);
        wall(ax, az, mxp, mzp, ga, gm, depth + 1); wall(mxp, mzp, bx, bz, gm, gb, depth + 1);
        return;
      }
      if (y - mn < TERRACE.minWall + TERRACE.lift) return;      // どこも ほぼ段の高さ: 壁なし
      walls.push({ ax, az, bx, bz, ya: ga - under - TERRACE.bury, yb: gb - under - TERRACE.bury });
    };
    for (let k = 0; k < 4; k++) {
      const [ax, az] = C[k], [bx, bz] = C[(k + 1) % 4];
      wall(ax, az, bx, bz, hf.meshSample(ax, az), hf.meshSample(bx, bz), 0);
    }
    out.set(l, { x0: X0, z0: Z0, x1: X1, z1: Z1, y, lo, walls });
  }
  return out;
}
