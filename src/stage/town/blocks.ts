/**
 * 潮見の街の中身 (M1): 街区ごとの建物、街灯・電柱、信号と横断歩道、踏切、橋。
 * 寸法はすべて scale.ts の決まりから。建物は「実際の道路の幅 + 歩道 + 後退距離」の外側にだけ置く。
 *
 * 1) planLots: 道路網ができた後・地形の前に、建物の敷地を決める (地形の地面の種類に使う)
 * 2) furnish: 地形ができた後に、高さを決めて部品と当たり判定を作る
 */
import { SCALE } from '../scale';
import { distToLine, mulberry32, segProject, type P2 } from '../geom';
import { LEVEL_SEP, type Road, type RoadNetwork, type Wall } from '../roads';
import type { Heightfield, Terrain } from '../terrain';
import { WATER_SPEC, isChannel } from '../terrain';
import type { Lot, TownLayout, Zone } from './layout';
import type { MapDef } from './mapdef';
import { towerParts, towerTop, type TowerSpec } from './tower';
import { planTerraces, TERRACE, type RoadSeg, type Terrace } from './terrace';
import type { MallSpec } from './extras';
import { Site, type SiteMap } from './site-map';

export type BuildingKind = 'office' | 'house' | 'apartment' | 'old' | 'tower';

export interface Building {
  x0: number; z0: number; x1: number; z1: number;
  /** 外壁の下端 (敷地の中で いちばん低い地面 − 0.3) と 屋上の高さ */
  y0: number; y1: number;
  /** 1 階の床の高さ (なし = y0 + 0.3)。床より 1 m 以上 低い地面の所は 基壇 (コンクリート) を見せる */
  floor?: number;
  floors: number; fh: number;
  kind: BuildingKind;
  /** 1階が店舗 */
  shop: boolean;
  roof: 'flat' | 'gable';
  /** 切妻の棟の向き (true = x 方向) */
  ridgeX: boolean;
  wall: number; roofColor: number;
  /** 窓の点灯パターンをずらす */
  seed: number;
  /** 超高層 (C4)。x0..z1 は台座 (または本体の最下段) の外形 */
  tower?: TowerSpec;
  /** ショッピングモール (C5) */
  mall?: MallSpec;
  /** 敷地の造成 (D4): 平らな段と 石積みの壁。床は 段の上面 */
  terrace?: Terrace;
}

/** 立っている部品 (位置と、腕・正面の向き) */
/** base: 近くの路面の高さ (灯りの輪を落とす高さ) */
export interface Prop { x: number; z: number; y: number; dx: number; dz: number; base?: number }
export interface Signal extends Prop { arm: number; axis: 0 | 1; plan?: number }
/** 路面の塗装 (横断歩道・停止線)。4点 (x,y,z) */
export type PaintQuad = [number, number, number][];
/** 高欄は 2 m ほどの小片 (区間 k の u0..u1、左右 s)。交差する道路が橋の上を通る所は置かない */
export interface Bridge { road: Road; i0: number; i1: number; half: number; pieces: { s: number; k: number; u0: number; u1: number }[]; /** 床版は 高架の描画 (roadside-scene) が描く */ noDeck?: boolean }
/**
 * 踏切の警報機 (柱)。正面 (dx,dz) は近づいてくる車の方。遮断かんは柱の機械箱から 道路の中央へ (armSide = +1: 柱の右) か
 * 中央分離帯の柱から路肩へ (−1) 伸びる。
 */
export interface Crossing extends Prop { road: Road; lc: number; arm: number; armSide: 1 | -1; median: boolean }
/** 踏切 (道路 × 線路)。tx,tz は道路の +s の向き、stop は 両方向の停止線の位置 (道路の s) */
export interface LevelCrossing {
  id: number; road: Road; x: number; z: number; y: number;
  roadS: number; railS: number; tx: number; tz: number; rx: number; rz: number;
  posts: Crossing[];
  /** 停止線: 道路の向き dir の車が止まる s */
  stop: { dir: 1 | -1; s: number }[];
  /** 踏切の板の半分の長さ (道路の向き、線路の中心から) */
  half: number;
}

export interface TownData {
  buildings: Building[];
  lamps: Prop[];          // 街灯 (8 m、腕つき)
  poles: Prop[];          // 電柱 (12 m、防犯灯つき)
  wires: { a: Prop; b: Prop }[];
  signals: Signal[];
  paint: PaintQuad[];
  crossings: Crossing[];  // 踏切の警報機
  levels: LevelCrossing[];  // 踏切
  plates: PaintQuad[];      // 踏切の板
  bridges: Bridge[];
  walls: Wall[];
}




/** 長方形が、どの道路の「舗装 + 歩道 + margin」にも触れないか */
export function clearOfRoads(net: RoadNetwork, x0: number, z0: number, x1: number, z1: number, margin: number) {
  // 先に 外接円で: どの道路も 円の外 (舗装 + 歩道 + margin) なら そのまま可
  const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2, R = Math.hypot(x1 - x0, z1 - z0) / 2;
  let far = true;
  net.forEachNear(cx, cz, R + 30, (o, _i, _t, d) => { if (d < o.hw + o.sec.sidewalk + margin + R) far = false; });
  if (far) return true;
  const pts: P2[] = [];
  const nx = Math.max(1, Math.ceil((x1 - x0) / 3)), nz = Math.max(1, Math.ceil((z1 - z0) / 3));
  for (let i = 0; i <= nx; i++) { const x = x0 + (x1 - x0) * i / nx; pts.push([x, z0], [x, z1]); }
  for (let j = 1; j < nz; j++) { const z = z0 + (z1 - z0) * j / nz; pts.push([x0, z], [x1, z]); }
  pts.push([(x0 + x1) / 2, (z0 + z1) / 2]);
  for (const [x, z] of pts) {
    let ok = true;
    net.forEachNear(x, z, 30, (o, _i, _t, d) => { if (d < o.hw + o.sec.sidewalk + margin) ok = false; });
    if (!ok) return false;
  }
  return true;
}

const WALLS = {
  office: [0xc9c6bd, 0xb7b9b8, 0xd8d2c4, 0xa9b3b8, 0xe2ddd2, 0x9fa4a6, 0xc4b59e],
  house: [0xe8e1d0, 0xd9d4c8, 0xcfc4ad, 0xe4dccb, 0xc9cdbf, 0xd6c3a6, 0xbfb6a6],
  old: [0x6b5442, 0x7a6450, 0xd9d2c0, 0x5e4a3a],
};
/** 超高層の外装の色 (ガラスは 映り込みの色味、窓は 壁の色) */
const TOWER_WALLS = {
  glass: [0xdce8f0, 0xd0dee8, 0xe6eef2, 0xc8d8e4, 0xdde6dc, 0xd4dcea, 0xeef0f2, 0xc8d4d8],
  office: [0xd8d4ca, 0xc4c2bc, 0xb8b2a6, 0xe0dcd2, 0xa8acae],
  res: [0xeae6dc, 0xdcd8ce, 0xd2ccc0, 0xe6e2da, 0xc8ccc8],
};
const ROOFS = [0x4a4f57, 0x3f4650, 0x5a4a3e, 0x6a3f33, 0x44505e, 0x575a5e];

type Rnd = () => number;

/**
 * 街区の内側 (外周の建物の列の裏) を埋める。
 *  res: 裏の家並み + 路地 / 団地 / 公園 / 学校 / 駐車場、old: 細い路地の 長屋の並び、
 *  mixed: 中層の中庭 / 駐車場 / 公園、cbd: 中庭の高い建物 / 低い店 / 駐車場
 */
function fillInterior(lots: Lot[], layout: TownLayout, zone: Zone, rnd: Rnd, x0: number, z0: number, x1: number, z1: number) {
  const W = x1 - x0, H = z1 - z0;
  const add = (ax: number, az: number, bx: number, bz: number, o: Partial<Lot> = {}) => {
    if (bx - ax < 3 || bz - az < 3) return;
    lots.push({ x: ax, z: az, w: bx - ax, d: bz - az, floors: 0, zone, ...o });
  };
  const park = (ax: number, az: number, bx: number, bz: number): boolean => {
    const r = Math.min(bx - ax, bz - az) / 2;
    const cx = (ax + bx) / 2, cz = (az + bz) / 2;
    if (r < 12 || layout.waterways.some((w) => distToLine(w.pts, cx, cz) < r + 30)) return false;     // 川べりは 木を立てられない
    layout.groves.push({ x: cx, z: cz, r: r + 4, d: 0.5 });
    return true;
  };
  /** 長い方の向きに 家の列を並べる。列の間は 路地 (alley) と 裏庭 (back) を交互に */
  const rows = (dep: () => number, front: () => number, gap: () => number, alley: number, back: number, o: Partial<Lot> = {}) => {
    const alongX = W >= H, L0 = alongX ? z0 : x0, L1 = alongX ? z1 : x1, A0 = alongX ? x0 : z0, A1 = alongX ? x1 : z1;
    const strips: { s0: number; s1: number; path: boolean }[] = [];
    let p = L0;
    for (let k = 0; ; k++) {
      const d = dep();
      if (p + d > L1) break;
      strips.push({ s0: p, s1: p + d, path: false });
      p += d;
      if (k % 2 === 0) {                 // 路地 (向かい合う 2 列の前)
        if (p + alley + 9 > L1) break;
        strips.push({ s0: p, s1: p + alley, path: true });
        p += alley;
      } else p += back;                  // 裏庭 (背中合わせの 2 列の間)
    }
    // 余りは 列の間に配る (最後の列を 端まで寄せる)
    const spare = L1 - (strips.length ? strips[strips.length - 1].s1 : L0);
    const sh = (i: number) => strips.length > 1 ? spare * i / (strips.length - 1) : spare / 2;
    strips.forEach((st, i) => {
      const s0 = st.s0 + sh(i), s1 = st.s1 + sh(i);
      if (st.path) {
        if (alongX) add(A0, s0, A1, s1, { use: 'path' }); else add(s0, A0, s1, A1, { use: 'path' });
        return;
      }
      let q = A0;
      while (q < A1 - 5) {
        const w = Math.min(front(), A1 - q);
        if (w >= 5 && rnd() > 0.06) { if (alongX) add(q, s0, q + w, s1, o); else add(s0, q, s1, q + w, o); }
        q += w + gap();
      }
    });
  };
  const houses = () => rows(() => 10 + rnd() * 3, () => 9.5 + rnd() * 4, () => 2.5 + rnd() * 2, 4.5, 3);
  const bars = () => {                    // 団地: 奥行き 11 m の 4〜5 階の棟を 14 m おきに。棟の間は 駐車場
    const alongX = W >= H, L0 = alongX ? z0 : x0, L1 = alongX ? z1 : x1, A0 = alongX ? x0 : z0, A1 = alongX ? x1 : z1;
    const n = Math.max(1, Math.floor((L1 - L0 + 14) / 25)), used = n * 11 + (n - 1) * 14, off = (L1 - L0 - used) / 2;
    const segs = A1 - A0 > 56 ? [[A0 + 2, (A0 + A1) / 2 - 3], [(A0 + A1) / 2 + 3, A1 - 2]] : [[A0 + 2, A1 - 2]];
    for (let i = 0; i < n; i++) {
      const s0 = L0 + off + i * 25, f = 4 + Math.floor(rnd() * 2);
      for (const [p0, p1] of segs) { if (alongX) add(p0, s0, p1, s0 + 11, { kind: 'apartment', floors: f }); else add(s0, p0, s0 + 11, p1, { kind: 'apartment', floors: f }); }
      if (i < n - 1) { const g0 = s0 + 11 + 3, g1 = s0 + 25 - 3; if (alongX) add(A0 + 2, g0, A1 - 2, g1, { use: 'parking' }); else add(g0, A0 + 2, g1, A1 - 2, { use: 'parking' }); }
    }
  };
  const school = () => {                  // 学校: 長い方の 片側に 3 階の校舎、残りは 校庭
    const alongX = W >= H, dep = 14;
    if (alongX) { add(x0 + 4, z0, x1 - 4, z0 + dep, { kind: 'office', floors: 3, shop: false }); add(x0, z0 + dep + 4, x1, z1, { use: 'yard' }); }
    else { add(x0, z0 + 4, x0 + dep, z1 - 4, { kind: 'office', floors: 3, shop: false }); add(x0 + dep + 4, z0, x1, z1, { use: 'yard' }); }
  };
  const lot = (o: Partial<Lot>, m = 0) => add(x0 + m, z0 + m, x1 - m, z1 - m, o);
  const ring = (d: number, front: () => number, gap: () => number, o: Partial<Lot>) => {   // 中庭をかこむ 一回り小さな列
    if (W < 2 * d + 8 || H < 2 * d + 8) { lot(o, 1); return; }
    for (const side of [0, 1]) { let x = x0; while (x < x1 - 5) { const w = Math.min(front(), x1 - x); add(x, side ? z1 - d : z0, x + w, side ? z1 : z0 + d, o); x += w + gap(); } }
    for (const side of [0, 1]) { let z = z0 + d + gap(); while (z < z1 - d - 5) { const w = Math.min(front(), z1 - d - 2 - z); add(side ? x1 - d : x0, z, side ? x1 : x0 + d, z + w, o); z += w + gap(); } }
  };
  const u = rnd(), small = Math.min(W, H);
  if (zone === 'old') {
    if (u < 0.85) rows(() => 8 + rnd() * 2, () => 6.5 + rnd() * 3.5, () => 0.6 + rnd() * 0.8, 2.5, 1.0);
    else if (!park(x0, z0, x1, z1)) rows(() => 8 + rnd() * 2, () => 6.5 + rnd() * 3.5, () => 0.6 + rnd() * 0.8, 2.5, 1.0);
  } else if (zone === 'res') {
    if (small > 55 && u < 0.12) school();
    else if (u < 0.6) houses();
    else if (u < 0.75 && small >= 30) bars();
    else if (u < 0.9 && park(x0, z0, x1, z1)) { /* 公園 */ }
    else if (u < 0.9) houses();
    else lot({ use: 'parking' }, 1);
  } else if (zone === 'mixed') {
    if (u < 0.5) ring(Math.min(15, small / 2 - 4), () => 12 + rnd() * 12, () => 1 + rnd() * 2, {});
    else if (u < 0.75 || !park(x0, z0, x1, z1)) lot({ use: 'parking' }, 1);
  } else {
    const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2, hw = Math.min(16, W / 2 - 3), hd = Math.min(16, H / 2 - 3);
    if (u < 0.65 && hw > 6 && hd > 6) {        // 中庭の高い建物 + まわりは 広場
      lot({ use: 'yard' }, 0.5);
      add(cx - hw, cz - hd, cx + hw, cz + hd, { floors: 0 });
    } else if (u < 0.85) ring(Math.min(12, small / 2 - 3), () => 10 + rnd() * 8, () => rnd() * 1.5, { kind: 'office', floors: 2 + Math.floor(rnd() * 2), shop: true });
    else lot({ use: 'parking' }, 1);
  }
}

/** 建物の敷地 (地形の前に決める) */
export function planLots(layout: TownLayout, net: RoadNetwork, def: MapDef): Lot[] {
  const T = layout.town, byId = new Map(net.roads.map((r) => [r.id, r]));
  const xs: number[] = [], zs: number[] = [];
  for (let x = T.x0; x <= T.x1; x += T.cell) xs.push(x);
  for (let z = T.z0; z <= T.z1; z += T.cell) zs.push(z);
  const roadX = (x: number, zm: number) => sxAt(byId, x, zm);
  const roadZ = (z: number) => byId.get(`sz${z}`);
  const B = SCALE.building, rnd = mulberry32(2024), lots: Lot[] = [];
  const keep = lotFilter(layout, net, def);
  const frontage = net.roads.filter((r) => r.type === 'frontage');

  for (let a = 0; a < xs.length - 1; a++) for (let b = 0; b < zs.length - 1; b++) {
    const xa = xs[a], xb = xs[a + 1], za = zs[b], zb = zs[b + 1];
    const zone = def.zoneAt(layout, (xa + xb) / 2, (za + zb) / 2);
    const back = zone === 'cbd' || zone === 'mixed' ? B.setbackCbd : B.setbackRes;
    const clr = (r: Road | undefined) => (r ? r.hw + r.sec.sidewalk : 4) + back;
    const zm = (za + zb) / 2;
    let X0 = xa + clr(roadX(xa, zm)), X1 = xb - clr(roadX(xb, zm)), Z0 = za + clr(roadZ(za)), Z1 = zb - clr(roadZ(zb));
    // 側道 (C): 街区の中を 縁に沿って通るなら、その外側 (歩道 + 後退) から
    for (const f of frontage) {
      const e = f.hw + f.sec.sidewalk + back, vert = Math.abs(f.x[0] - f.x[f.n - 1]) < 1;
      const c = vert ? f.x[0] : f.z[0], s0 = vert ? Math.min(f.z[0], f.z[f.n - 1]) : Math.min(f.x[0], f.x[f.n - 1]), s1 = vert ? Math.max(f.z[0], f.z[f.n - 1]) : Math.max(f.x[0], f.x[f.n - 1]);
      const [lo, hi, p0, p1] = vert ? [xa, xb, za, zb] : [za, zb, xa, xb];
      if (c <= lo || c >= hi || s1 <= p0 || s0 >= p1) continue;
      if (vert) { if (c < (xa + xb) / 2) X0 = Math.max(X0, c + e); else X1 = Math.min(X1, c - e); }
      else if (c < (za + zb) / 2) Z0 = Math.max(Z0, c + e); else Z1 = Math.min(Z1, c - e);
    }
    if (X1 - X0 < 20 || Z1 - Z0 < 20) continue;
    if (def.planBlock?.({ layout, net, zone, a, b, x0: X0, z0: Z0, x1: X1, z1: Z1, lots, clear: (x0, z0, x1, z1) => keep({ x: x0, z: z0, w: x1 - x0, d: z1 - z0, floors: 0, zone }) })) continue;
    // 奥行き・間口・すき間 (区域ごと)
    const depth = zone === 'cbd' ? 24 + rnd() * 10 : zone === 'mixed' ? 16 + rnd() * 6 : zone === 'old' ? 9 + rnd() * 2 : 10 + rnd() * 3;
    const front = (): number => zone === 'cbd' ? 18 + rnd() * 18 : zone === 'mixed' ? 12 + rnd() * 12 : zone === 'old' ? 7 + rnd() * 4 : 9.5 + rnd() * 4;
    const gap = (): number => zone === 'cbd' ? rnd() * 2 : zone === 'mixed' ? 1 + rnd() * 2 : zone === 'old' ? 0.6 + rnd() * 0.8 : 2.5 + rnd() * 2;
    const D = Math.min(depth, (Math.min(X1 - X0, Z1 - Z0) - 2) / 2);
    const push = (x0: number, z0: number, x1: number, z1: number) => {
      if (x1 - x0 < 5 || z1 - z0 < 5) return;
      if (rnd() < (zone === 'res' ? 0.1 : 0.05)) return;              // 空き地・駐車場
      lots.push({ x: x0, z: z0, w: x1 - x0, d: z1 - z0, floors: 0, zone });
    };
    // 北と南の列は端から端まで、東と西の列はその間
    for (const side of [0, 1]) {
      let x = X0;
      while (x < X1 - 5) { const w = Math.min(front(), X1 - x); push(x, side ? Z1 - D : Z0, x + w, side ? Z1 : Z0 + D); x += w + gap(); }
    }
    for (const side of [0, 1]) {
      let z = Z0 + D + gap();
      while (z < Z1 - D - 5) { const w = Math.min(front(), Z1 - D - gap() - z); push(side ? X1 - D : X0, z, side ? X1 : X0 + D, z + w); z += w + gap(); }
    }
    // ---- 街区の内側 (B3): 外周の列の裏を 区域ごとに埋める。乱数は街区ごと (外周の並びは変えない) ----
    const r2 = mulberry32(7919 + a * 131 + b * 17);
    const yard = zone === 'old' ? 1.0 : zone === 'res' ? 3 : zone === 'mixed' ? 2 : 1.5;
    const IX0 = X0 + D + yard, IX1 = X1 - D - yard, IZ0 = Z0 + D + yard, IZ1 = Z1 - D - yard;
    if (IX1 - IX0 >= 14 && IZ1 - IZ0 >= 14) fillInterior(lots, layout, zone, r2, IX0, IZ0, IX1, IZ1);
  }
  return lots.filter(keep);
}

/** 敷地の選別: 川・線路・神社の丘・道路にかかるものは除く */
function lotFilter(layout: TownLayout, net: RoadNetwork, def: MapDef) {
  const rail = net.roads.find((r) => r.id === 'rail');
  const railPts = rail ? Array.from({ length: rail.n }, (_, i) => [rail.x[i], rail.z[i]] as P2) : null;
  const wbox = layout.waterways.map((w) => [w, [Math.min(...w.pts.map((p) => p[0])), Math.min(...w.pts.map((p) => p[1])), Math.max(...w.pts.map((p) => p[0])), Math.max(...w.pts.map((p) => p[1]))]] as const);
  return (l: Lot) => {
    const cx = l.x + l.w / 2, cz = l.z + l.d / 2, R = Math.hypot(l.w, l.d) / 2;
    if (def.keepOut.some((k) => Math.hypot(cx - k.x, cz - k.z) < k.r + R)) return false;
    for (const [w, bb] of wbox) {
      const sp = WATER_SPEC[w.kind];
      if (cx < bb[0] - R - 60 || cx > bb[2] + R + 60 || cz < bb[1] - R - 60 || cz > bb[3] + R + 60) continue;   // 外接箱から遠い
      if (distToLine(w.pts, cx, cz) < (isChannel(w.kind) ? sp.t + sp.apron + 4 : sp.W + 2) + R) return false;
    }
    if (rail && railPts) {
      if (def.railRect) {
        // 敷地の長方形と 線路の中心線の 最も近い所 (大きな街区も 線路のそばだけを 除く)
        const lim = rail.hw + 4, x1 = l.x + l.w, z1 = l.z + l.d;
        for (const [px, pz] of railPts) if (Math.hypot(Math.max(l.x - px, 0, px - x1), Math.max(l.z - pz, 0, pz - z1)) < lim) return false;
      } else if (distToLine(railPts, cx, cz) < rail.hw + 4 + R) return false;
    }
    return clearOfRoads(net, l.x, l.z, l.x + l.w, l.z + l.d, 0.8);
  };
}

/**
 * 建物の足もと: 敷地の中の 地面の 最低・最高・中央値。描画の三角形の高さで、外周 1 m おきと 内側の 格子点 (4 m) を見る
 * (角だけを見ると 道路の法面が 敷地の縁に入り込んだ所を 見落とす)
 */
export function footing(hf: Heightfield, x0: number, z0: number, x1: number, z1: number) {
  const hs: number[] = [];
  const nx = Math.max(1, Math.ceil((x1 - x0) / 1)), nz = Math.max(1, Math.ceil((z1 - z0) / 1));
  for (let i = 0; i <= nx; i++) { const x = x0 + (x1 - x0) * i / nx; hs.push(hf.meshSample(x, z0), hf.meshSample(x, z1)); }
  for (let j = 1; j < nz; j++) { const z = z0 + (z1 - z0) * j / nz; hs.push(hf.meshSample(x0, z), hf.meshSample(x1, z)); }
  const st = hf.step;
  for (let x = Math.ceil((x0 - hf.x0) / st) * st + hf.x0; x < x1; x += st) for (let z = Math.ceil((z0 - hf.z0) / st) * st + hf.z0; z < z1; z += st) hs.push(hf.meshSample(x, z));
  hs.sort((a, b) => a - b);
  return { lo: hs[0], hi: hs[hs.length - 1], mid: hs[hs.length >> 1] };
}

/**
 * 全部の建物 (街区・沿道・モール・駅ビル) の 外壁を 敷地の いちばん低い地面まで 下ろす (建物の下が 空かない)。
 * 1 階の床は そのまま (決まっていなければ 今の y0 + 0.3)。ステージの組み立ての最後に呼ぶ
 */
export function settleBuildings(buildings: Building[], hf: Heightfield) {
  for (const b of buildings) {
    if (b.terrace) continue;                   // 段の上 (段の壁が 地面まで)
    b.floor ??= b.y0 + 0.3;
    const { lo } = footing(hf, b.x0, b.z0, b.x1, b.z1);
    if (b.y0 > lo - 0.3) b.y0 = lo - 0.3;
    if (b.tower) b.tower.foot = Math.min(b.tower.foot ?? Infinity, b.y0 + 0.3);
  }
}

/** 地形ができた後: 建物の高さ、街の部品、当たり判定 */
export function furnish(layout: TownLayout, net: RoadNetwork, terrain: Terrain, def: MapDef, site: SiteMap): TownData {
  const hf = terrain.hf, rnd = mulberry32(77), T = layout.town;
  const buildings: Building[] = [], walls: Wall[] = [];
  // 柱の当たり判定。高さ y (根もと) があれば その上下だけ (高架の上の柱が 下の道路の車に当たらない)
  const box = (x: number, z: number, s: number, y?: number) => {
    const yy = y === undefined ? {} : { y0: y - 2, y1: y + 8 };
    walls.push({ ax: x - s, az: z - s, bx: x + s, bz: z - s, ...yy }, { ax: x + s, az: z - s, bx: x + s, bz: z + s, ...yy }, { ax: x + s, az: z + s, bx: x - s, bz: z + s, ...yy }, { ax: x - s, az: z + s, bx: x - s, bz: z - s, ...yy });
  };

  // ---- 建物 ----
  // 坂の敷地は 平らな段に (D4)
  const terraces = planTerraces(layout.lots, hf, (x, z, rad) => {
    const out: RoadSeg[] = [];
    net.forEachNear(x, z, rad + net.maxHw + 8, (o, i, _t, d) => {
      // 線路は 柵 (中心から 8 m) の外まで
      const W = o.type === 'railway' ? Math.max(o.hw + TERRACE.roadClear, 8.6) : o.hw + o.sec.sidewalk + TERRACE.roadClear;
      if (d < rad + W) out.push({ ax: o.x[i], az: o.z[i], bx: o.x[i + 1], bz: o.z[i + 1], W });
    });
    return out;
  });
  for (const l of layout.lots) {
    if (l.use) continue;                       // 路地・駐車場・校庭: 地面だけ
    const x0 = l.x, z0 = l.z, x1 = l.x + l.w, z1 = l.z + l.d;
    // 1 階の床 = 敷地の地面の中央値 (縁に入り込んだ 道路の法面に 引きずられない)。外壁は いちばん低い地面まで
    // 段のある敷地は 床 = 段の上面、外壁は 段の中へ 0.3 m
    const tr = terraces.get(l);
    const f0 = footing(hf, x0, z0, x1, z1);
    const lo = tr ? tr.y - 0.3 : f0.lo, hi = tr ? tr.y : f0.hi, floor = tr ? tr.y : f0.mid;
    // 当たり判定: 段の外形 (段がなければ 建物の外形)
    const [cx0, cz0, cx1, cz1] = tr ? [tr.x0, tr.z0, tr.x1, tr.z1] : [x0, z0, x1, z1];
    if (l.tower) {                             // 超高層 (C4)
      const tw: TowerSpec = { ...l.tower, ground: floor, foot: lo };
      const floors = tw.podium + tw.tiers.reduce((s, t) => s + t[0], 0);
      buildings.push({
        x0, z0, x1, z1, y0: lo - 0.3, floor, y1: towerTop(towerParts(tw, { x0, z0, x1, z1 })), floors, fh: tw.fh, kind: 'tower', shop: tw.podium > 0, roof: 'flat', ridgeX: l.w >= l.d,
        wall: TOWER_WALLS[tw.skin][Math.floor(rnd() * TOWER_WALLS[tw.skin].length)], roofColor: 0x8c8c88, seed: Math.floor(rnd() * 64), tower: tw,
      });
      walls.push({ ax: x0, az: z0, bx: x1, bz: z0 }, { ax: x1, az: z0, bx: x1, bz: z1 }, { ax: x1, az: z1, bx: x0, bz: z1 }, { ax: x0, az: z1, bx: x0, bz: z0 });
      continue;
    }
    const dc = Math.hypot((x0 + x1) / 2 - T.cbd[0], (z0 + z1) / 2 - T.cbd[1]);
    let kind: BuildingKind, floors: number;
    if (l.zone === 'cbd') { const F = def.cbdFloors; kind = 'office'; floors = F.base + Math.floor(rnd() * rnd() * F.extra * (1 - dc / F.radius)) + Math.floor(rnd() * F.jitter); }
    else if (l.zone === 'mixed') { kind = 'office'; floors = 3 + Math.floor(rnd() * 5); }
    else if (l.zone === 'old') { kind = 'old'; floors = rnd() < 0.7 ? 2 : 1; }
    else if (rnd() < 0.12 && l.w * l.d > 110) { kind = 'apartment'; floors = 3 + Math.floor(rnd() * 3); }
    else { kind = 'house'; floors = 2; }
    if (l.kind) kind = l.kind;
    if (l.floors > 0) floors = l.floors;
    const fh = kind === 'office' ? SCALE.floor.shop : SCALE.floor.house;
    const gable = kind === 'house' || kind === 'old';
    const pal = kind === 'office' ? WALLS.office : kind === 'old' ? WALLS.old : WALLS.house;
    buildings.push({
      x0, z0, x1, z1, y0: lo - 0.3, floor, y1: Math.max(floor + floors * fh, hi + fh) + (kind === 'office' ? 0.6 : 0.3), floors, fh, kind,
      shop: l.shop ?? (kind === 'office' && (l.zone === 'cbd' || rnd() < 0.7)), roof: gable ? 'gable' : 'flat', ridgeX: l.w >= l.d,
      wall: pal[Math.floor(rnd() * pal.length)], roofColor: ROOFS[Math.floor(rnd() * ROOFS.length)], seed: Math.floor(rnd() * 64),
      ...(tr ? { terrace: tr } : {}),
    });
    walls.push({ ax: cx0, az: cz0, bx: cx1, bz: cz0 }, { ax: cx1, az: cz0, bx: cx1, bz: cz1 }, { ax: cx1, az: cz1, bx: cx0, bz: cz1 }, { ax: cx0, az: cz1, bx: cx0, bz: cz0 });
  }

  site.addBuildings(buildings);

  // ---- 街灯・電柱 ---- (立ててよい所は 地面の分類 (site-map の PLACE) で決める)
  const lamps: Prop[] = [], poles: Prop[] = [], wires: { a: Prop; b: Prop }[] = [];
  const at = (r: Road, s: number) => {           // 道路の距離 s の位置の区間と t
    let i = 0; while (i < r.n - 2 && r.s[i + 1] < s) i++;
    return { i, t: Math.min(1, Math.max(0, (s - r.s[i]) / (r.s[i + 1] - r.s[i] || 1))) };
  };
  const place = (r: Road, s: number, off: number, curb: number): Prop => {
    const { i, t } = at(r, s);
    const x = r.x[i] + (r.x[i + 1] - r.x[i]) * t, z = r.z[i] + (r.z[i + 1] - r.z[i]) * t;
    const nx = -r.tz[i], nz = r.tx[i];
    const px = x + nx * off, pz = z + nz * off;
    // 腕 (正面) は道路の中心へ向ける
    const base = r.surfaceH(i, t, Math.sign(off) * Math.min(Math.abs(off), r.hw)) + r.rank * 0.004;
    return { x: px, z: pz, y: base + curb, dx: -nx * Math.sign(off), dz: -nz * Math.sign(off), base };
  };
  for (const r of net.roads) {
    const sw = r.sec.sidewalk;
    if (r.type === 'boulevard' || r.type === 'avenue' || r.type === 'arterial' || r.type === 'collector' || r.type === 'frontage') {
      const sp = SCALE.lamp.spacing;
      for (const side of [-1, 1]) for (let s = side > 0 ? 8 : 8 + sp / 2; s < r.length - 8; s += sp) {
        const p = place(r, s, side * (r.hw + sw - 0.6), SCALE.curb);
        // 交わる道路の口 (その車道から 自分の歩道の幅 + 2 m) には 立てない
        if (!site.ok('lamp', p.x, p.z, { own: r, y: p.base, roadRad: sw + 1.7 })) continue;
        lamps.push(p); box(p.x, p.z, 0.15, p.y);
      }
    } else if (r.type === 'coast') {
      for (let s = 10; s < r.length - 10; s += 40) {
        const { i } = at(r, s), side = r.tx[i] > 0 ? 1 : -1;   // 陸側 (南) に立てる (右の法線の z 成分 = tx)
        const p = place(r, s, side * (r.hw + 1.3), 0);
        if (!site.ok('lamp', p.x, p.z, { own: r, y: p.base })) continue;
        if (Math.abs(p.y - hf.sample(p.x, p.z)) > 0.6) continue;              // 盛土の法面の上には立てない
        lamps.push(p); box(p.x, p.z, 0.15, p.y);
      }
    } else if (r.type === 'local' || r.type === 'rural') {
      // 電柱: 街路は片側、田舎道は 東・南の側 (舗装端の 0.55 m 外。田舎道は 路肩の外 1 m)
      const side = r.type === 'rural' ? 1 : r.id.startsWith('sx') ? 1 : -1;
      let prev: Prop | null = null;
      for (let s = 12; s < r.length - 6; s += SCALE.pole.spacing) {
        const p = place(r, s, side * (r.hw + (r.type === 'rural' ? 1.0 : 0.55)), 0);
        const bad = site.bad('pole', p.x, p.z, { own: r, y: p.base });
        if (bad & Site.UnderDeck) { prev = null; continue; }               // 跨線橋の下: 柱も電線も通さない
        if (bad) continue;
        if (r.type === 'rural' && (r.struct[at(r, s).i] || Math.abs(p.y - hf.sample(p.x, p.z)) > 0.6)) continue;   // 橋・盛土の法面には立てない
        poles.push(p); box(p.x, p.z, 0.2, p.y);
        if (prev && Math.hypot(prev.x - p.x, prev.z - p.z) < SCALE.pole.spacing * 2.2) wires.push({ a: prev, b: p });
        prev = p;
      }
    }
  }

  // ---- 信号・横断歩道・停止線 (補助幹線以上どうしの交差点) ----
  const signals: Signal[] = [], paint: PaintQuad[] = [];
  const byId = new Map(net.roads.map((r) => [r.id, r]));
  const xs: number[] = [], zs: number[] = [];
  for (let x = T.x0; x <= T.x1; x += T.cell) xs.push(x);
  for (let z = T.z0; z <= T.z1; z += T.cell) zs.push(z);
  // 塗る面の高さ: paintY があれば その高さの路面 (高架の下の交差点で 高架の上に塗らない)
  let paintY: number | undefined;
  const surf = (x: number, z: number) => { const h = net.query(x, z, 0.5, paintY); return h ? h.h + h.road.rank * 0.004 + 0.03 : hf.sample(x, z) + 0.03; };
  // 塗ってよいか (車道の上: site-map の PLACE.paint)。横断歩道は 中央と両端、停止線は 中央で見る
  const paintable = (x: number, z: number) => site.ok('paint', x, z, paintY === undefined ? {} : { y: paintY });
  const crosswalk = (cx: number, cz: number, tx: number, tz: number, lx: number, lz: number, span: number) => {
    const cw = SCALE.crosswalk;
    if (!paintable(cx, cz) || !paintable(cx + lx * (span - cw.stripe), cz + lz * (span - cw.stripe)) || !paintable(cx - lx * (span - cw.stripe), cz - lz * (span - cw.stripe))) return;
    for (let o = -span + cw.stripe / 2; o <= span - cw.stripe / 2 + 1e-6; o += cw.stripe * 2) quad(cx + lx * o, cz + lz * o, tx, tz, cw.width, cw.stripe);
  };
  const stopLine = (x: number, z: number, tx: number, tz: number, len: number) => { if (paintable(x, z)) quad(x, z, tx, tz, SCALE.stopLine.width, len); };
  const quad = (cx: number, cz: number, ux: number, uz: number, lu: number, lv: number) => {
    // 中心 (cx,cz)、u 方向の長さ lu、それに垂直な長さ lv の長方形 (反時計回り)
    const vx = -uz, vz = ux, q: PaintQuad = [];
    for (const [a, b] of [[-1, -1], [-1, 1], [1, 1], [1, -1]]) {
      const x = cx + ux * a * lu / 2 + vx * b * lv / 2, z = cz + uz * a * lu / 2 + vz * b * lv / 2;
      q.push([x, surf(x, z), z]);
    }
    paint.push(q);
  };
  for (const X of xs) for (const Z of zs) {
    const rx = sxAt(byId, X, Z), rz = byId.get(`sz${Z}`);
    if (!rx || !rz || rx.rank < 3 || rz.rank < 3) continue;
    // 立体交差 (大通りの跨線橋の下を通る道) には 信号を置かない
    if (Math.abs(levelAt(rz, X, Z) - levelAt(rx, X, Z)) > LEVEL_SEP) continue;
    const plan = def.signalPlan?.(X, Z) ?? 0;
    paintY = levelAt(rx, X, Z);
    for (const [tx, tz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const own = tx !== 0 ? rz : rx, cross = tx !== 0 ? rx : rz;      // x 方向に走る = z 一定の道路
      const lx = tz, lz = -tx;                                         // 進行方向の左
      const dc = cross.hw + cross.sec.sidewalk;
      // この向きから 交差点へ来る道路がない (格子の端・T 字路の 突き当たり側): 信号も 横断歩道も 停止線も いらない
      if (!site.armThere(X - tx * (dc + 8), Z - tz * (dc + 8), tx, tz, paintY)) continue;
      // 信号: 交差点の向こう側・左の歩道に立て、腕を車線の上へ
      const px = X + tx * (dc - 1.2) + lx * (own.hw + Math.max(0.8, own.sec.sidewalk - 0.8)), pz = Z + tz * (dc - 1.2) + lz * (own.hw + Math.max(0.8, own.sec.sidewalk - 0.8));
      // 柱の根もとの高さ: 腕の下の路面に合わせる (盛土・高架の交差点で 地面が路面より低くても 灯器が低くならない)
      const off = own.hw + Math.max(0.8, own.sec.sidewalk - 0.8), rh = net.query(px - lx * (off - own.hw + 1), pz - lz * (off - own.hw + 1), 0.5, levelAt(own, X, Z));
      const sy = rh ? rh.h : hf.sample(px, pz);
      if (site.ok('signal', px, pz, { own, y: sy })) {
        signals.push({ x: px, z: pz, y: sy + (own.sec.sidewalk > 0 ? SCALE.curb : 0), dx: -tx, dz: -tz, arm: Math.min(own.hw, 7), axis: tx !== 0 ? 0 : 1, ...(plan ? { plan } : {}) });
        box(px, pz, 0.15, signals[signals.length - 1].y);
      }
      // 横断歩道 (交差点の手前) と停止線 (左側の車線だけ)
      const cw = SCALE.crosswalk, c0 = dc + 0.5 + cw.width / 2;
      const cx = X - tx * c0, cz = Z - tz * c0, span = own.hw - 0.6;
      crosswalk(cx, cz, tx, tz, lx, lz, span);
      const sl = c0 + cw.width / 2 + SCALE.stopLine.gap + SCALE.stopLine.width / 2, inner = own.sec.median / 2 + 0.1, outer = own.hw - own.sec.outerShoulder;
      stopLine(X - tx * sl + lx * (inner + outer) / 2, Z - tz * sl + lz * (inner + outer) / 2, tx, tz, outer - inner);
    }
    // スクランブル交差点 (歩行者だけが渡る時間がある): 対角線の横断歩道 2 本
    if (plan === 2) {
      const cw = SCALE.crosswalk, L = Math.hypot(rx.hw, rz.hw) * 2 - 4;
      for (const sg of [1, -1]) {
        const ux = rx.hw / Math.hypot(rx.hw, rz.hw), uz = sg * rz.hw / Math.hypot(rx.hw, rz.hw);
        const vx = -uz, vz = ux;
        for (let o = -L / 2 + cw.stripe / 2; o <= L / 2 - cw.stripe / 2 + 1e-6; o += cw.stripe * 2) {
          if (Math.abs(o) < cw.width * 0.8) continue;                          // 中心は 2 本が重なるので空ける
          quad(X + ux * o, Z + uz * o, vx, vz, cw.width, cw.stripe);
        }
      }
    }
  }
  // 斜めの道路などの 格子の外の 信号のある交差点 (どんな角度でも): 交わる道路ごとに 向こう側の左に信号、手前に横断歩道と停止線
  for (const id of def.freeSignals ?? []) {
    const d = byId.get(id);
    if (!d) continue;
    for (const o of net.roads) {
      if (o === d || o.rank < 3 || o.sec.oneWay || o.type === 'expressway' || o.type === 'railway') continue;
      for (let i = 0; i < d.n - 1; i++) {
        const hit = segCross(d, i, o);
        if (!hit) continue;
        const [X, Z] = hit;
        if (Math.abs(levelAt(d, X, Z) - levelAt(o, X, Z)) > LEVEL_SEP) continue;
        // 側道の端 (本線の交差点と 一つにまとめた交差点): 側道から来る向きの 信号・横断歩道・停止線だけ (交わる道路の分は 格子の交差点のもの)
        const endHit = d.type === 'frontage' && (Math.hypot(X - d.x[0], Z - d.z[0]) < 3 || Math.hypot(X - d.x[d.n - 1], Z - d.z[d.n - 1]) < 3);
        const tan = (r: Road) => { let k = 0, b = Infinity; for (let q = 0; q < r.n - 1; q++) { const e = (r.x[q] - X) ** 2 + (r.z[q] - Z) ** 2; if (e < b) { b = e; k = q; } } return { k, tx: r.tx[k], tz: r.tz[k] }; };
        const sOn = (r: Road) => { let b = Infinity, sv = 0; for (let q = 0; q < r.n; q++) { const e = (r.x[q] - X) ** 2 + (r.z[q] - Z) ** 2; if (e < b) { b = e; sv = r.s[q]; } } return sv; };
        const plan = def.signalPlan?.(X, Z) ?? 0;
        paintY = levelAt(d, X, Z);
        for (const [own, cross] of [[d, o], [o, d]] as const) {
          if (endHit && own !== d) continue;
          const t = tan(own), c = tan(cross), sin = Math.max(0.3, Math.abs(t.tx * c.tz - t.tz * c.tx)), cos = Math.abs(t.tx * c.tx + t.tz * c.tz);
          // 信号の向き: 東西に近い方が 0 (交通の signalAxis と同じ決め方)
          const axis: 0 | 1 = Math.abs(t.tx) > Math.abs(c.tx) ? 0 : Math.abs(t.tx) < Math.abs(c.tx) ? 1 : (Math.abs(t.tx) > 0.7 ? 0 : 1);
          const so = sOn(own);
          for (const dir of [1, -1]) {
            if (so - dir * 30 < 0 || so - dir * 30 > own.length) continue;       // こちら向きに 交差点へ来る車線がない (T 字路の 突き当たり側)
            const tx = t.tx * dir, tz = t.tz * dir, lx = tz, lz = -tx;
            // 交わる道路の 歩道の外の線まで (斜めなら 自分の幅のぶん さらに先まで)
            const dc = (cross.hw + cross.sec.sidewalk) / sin + own.hw * cos / sin;
            // 側道の端は 道路が続かないが、交わる道路の 向こう側の歩道に立てる
            if (endHit || (so + dir * (dc + 2) >= 0 && so + dir * (dc + 2) <= own.length)) {
              const side = own.hw + Math.max(0.8, own.sec.sidewalk - 0.8);
              // 斜めに交わると 柱が 交わる道路の車道に かかることがある: その時は 交差点から 1 m ずつ 4 m まで 先へずらす
              let px = 0, pz = 0, sy = 0, ok = false;
              for (let push = 0; push <= 4 && !ok; push++) {
                px = X + tx * (dc - 1.2 + push) + lx * side; pz = Z + tz * (dc - 1.2 + push) + lz * side;
                const rh = net.query(px - lx * (side - own.hw + 1), pz - lz * (side - own.hw + 1), 0.5, levelAt(own, X, Z));      // 高架の下でも 自分の道路の高さ
                sy = rh ? rh.h : hf.sample(px, pz);
                ok = site.ok('signal', px, pz, { own, y: sy });
              }
              if (ok) {
                signals.push({ x: px, z: pz, y: sy + (own.sec.sidewalk > 0 ? SCALE.curb : 0), dx: -tx, dz: -tz, arm: Math.min(own.hw, 7), axis, ...(plan ? { plan } : {}) });
                box(px, pz, 0.15, signals[signals.length - 1].y);
              }
            }
            const cw = SCALE.crosswalk, c0 = dc + 0.5 + cw.width / 2;
            const cx = X - tx * c0, cz = Z - tz * c0, span = own.hw - 0.6;
            crosswalk(cx, cz, tx, tz, lx, lz, span);
            const sl = c0 + cw.width / 2 + SCALE.stopLine.gap + SCALE.stopLine.width / 2, inner = own.sec.median / 2 + 0.1, outer = own.hw - own.sec.outerShoulder;
            stopLine(X - tx * sl + lx * (inner + outer) / 2, Z - tz * sl + lz * (inner + outer) / 2, tx, tz, outer - inner);
          }
        }
        i += 4;                                                               // 同じ交差点を 2 度数えない
      }
    }
  }
  paintY = undefined;
  // 田舎道の環状線 × IC 取付道路 (街の格子の外の 信号のある交差点)。歩道がないので 路肩の外に柱、停止線だけ
  const stem = byId.get('ic0-stem'), loop = byId.get('rloop');
  if (stem && loop) for (let i = 0; i < loop.n - 1; i++) {
    const hit = segCross(loop, i, stem);
    if (!hit) continue;
    const X = hit[0], Z = hit[1];
    for (const [tx, tz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const own = tx !== 0 ? loop : stem, cross = tx !== 0 ? stem : loop;
      const lx = tz, lz = -tx, dc = cross.hw + 1.5;
      const px = X + tx * dc + lx * (own.hw + 0.8), pz = Z + tz * dc + lz * (own.hw + 0.8);
      signals.push({ x: px, z: pz, y: hf.sample(px, pz), dx: -tx, dz: -tz, arm: Math.min(own.hw, 7), axis: tx !== 0 ? 0 : 1, plan: 1 });
      box(px, pz, 0.15);
      const sl = dc + 1.5, outer = own.hw - own.sec.outerShoulder;
      stopLine(X - tx * sl + lx * (0.1 + outer) / 2, Z - tz * sl + lz * (0.1 + outer) / 2, tx, tz, outer - 0.1);
    }
    break;
  }

  // ---- 踏切 ----
  // 両方向から来る車の左側と右側に警報機と遮断かん (全遮断: 線路の手前と向こうの両側とも 道路の全幅をふさぐ)。
  // 遮断かんが 8 m を超える広い道路で 中央分離帯がある所は、分離帯にも柱を立てて 2 本でふさぐ
  const crossings: Crossing[] = [], levels: LevelCrossing[] = [], plates: PaintQuad[] = [];
  const rail = byId.get('rail');
  const HINGE = 0.3;
  if (rail) for (const r of net.roads) {
    if (r === rail) continue;
    for (let i = 0; i < r.n - 1; i++) {
      // 道路の区間と線路の中心線の交点
      for (let k = 0; k < rail.n - 1; k++) {
        const ax = r.x[i], az = r.z[i], bx = r.x[i + 1], bz = r.z[i + 1], cx = rail.x[k], cz = rail.z[k], ex = rail.x[k + 1], ez = rail.z[k + 1];
        const ux = bx - ax, uz = bz - az, vx = ex - cx, vz = ez - cz, den = ux * vz - uz * vx;
        if (Math.abs(den) < 1e-9) continue;
        const t = ((cx - ax) * vz - (cz - az) * vx) / den, u = ((cx - ax) * uz - (cz - az) * ux) / den;
        if (t < 0 || t > 1 || u < 0 || u > 1) continue;
        const X = ax + ux * t, Z = az + uz * t, tx = r.tx[i], tz = r.tz[i];
        // 立体交差 (跨線橋) は踏切にしない
        if (Math.abs(r.h[i] + (r.h[i + 1] - r.h[i]) * t - (rail.h[k] + (rail.h[k + 1] - rail.h[k]) * u)) > LEVEL_SEP) continue;
        const rl = Math.hypot(vx, vz), rx = vx / rl, rz = vz / rl;
        // 線路を斜めに渡る分、道路の向きで見た線路の幅は広くなる
        const sinA = Math.max(0.5, Math.abs(tx * rz - tz * rx));
        const back = (rail.hw + 2.2) / sinA, half = (rail.hw - 0.4) / sinA;
        const lc: LevelCrossing = {
          id: levels.length, road: r, x: X, z: Z, y: hf.sample(X, Z), roadS: r.s[i] + (r.s[i + 1] - r.s[i]) * t, railS: rail.s[k] + (rail.s[k + 1] - rail.s[k]) * u,
          tx, tz, rx, rz, posts: [], stop: [], half,
        };
        const med = r.sec.median / 2, edge = r.hw + 0.9;
        for (const dir of [1, -1] as const) {
          const fx = tx * dir, fz = tz * dir, lx = fz, lz = -fx;
          const post = (side: number, arm: number, armSide: 1 | -1, median: boolean) => {
            const px = X - fx * back + lx * side, pz = Z - fz * back + lz * side;
            const c: Crossing = { x: px, z: pz, y: hf.sample(px, pz), dx: -fx, dz: -fz, road: r, lc: lc.id, arm, armSide, median };
            crossings.push(c); lc.posts.push(c);
            box(px, pz, median ? 0.12 : 0.15);
          };
          const full = edge - HINGE - Math.max(med, 0) - 0.3;
          if (full > 8 && med > 0.5) {
            // 路肩の柱と分離帯の柱から 1 本ずつ (真ん中で 20 cm あける)
            const mid = (r.hw + med) / 2, inner = med - 0.6;
            post(edge, edge - HINGE - mid - 0.1, 1, false);
            post(inner, mid - inner - HINGE - 0.1, -1, true);
            // 反対側 (出ていく側) の車道にも 同じ 2 本
            post(-edge, edge - HINGE - mid - 0.1, -1, false);
            post(-inner, mid - inner - HINGE - 0.1, 1, true);
          } else {
            // 分離帯のない道路: 入ってくる側の左と、反対の (出ていく) 側の右にも柱を立て、道路の両側とも ふさぐ
            const len = edge - HINGE - 0.12;       // 2 本のかんの先どうしが 中央線の上で ほぼつく
            post(edge, len, 1, false);
            post(-edge, len, -1, false);
          }
          const sd = back + 1.6;
          lc.stop.push({ dir, s: lc.roadS - dir * sd });
          // 停止線 (入ってくる側の車線だけ)
          const inner = med + 0.1, outer = r.hw - r.sec.outerShoulder;
          quad(X - fx * sd + lx * (inner + outer) / 2, Z - fz * sd + lz * (inner + outer) / 2, fx, fz, SCALE.stopLine.width, outer - inner);
        }
        // 踏切の板 (複線をまとめて 1 枚、外側のレールの外 45 cm まで。歩道の上もつなぐ)。
        // 高さは 交わる道路 (r) の路面から決める (線路の路面を引くと 8 mm 低く、アスファルトに隠れる)
        const wid = (r.hw + r.sec.sidewalk + 0.3) / sinA, nx = -rz, nz = rx, ds = r.s[i + 1] - r.s[i] || 1;
        const grade = (r.h[i + 1] - r.h[i]) / ds, tw = SCALE.rail.trackSpacing / 2 + SCALE.rail.gauge / 2 + 0.45;
        const q: PaintQuad = [];
        for (const [a, b] of [[-1, -1], [-1, 1], [1, 1], [1, -1]]) {
          const x = X + rx * a * wid + nx * b * tw, z = Z + rz * a * wid + nz * b * tw;
          const off = (x - X) * -tz + (z - Z) * tx, lon = (x - X) * tx + (z - Z) * tz;
          q.push([x, r.surfaceH(i, t, off) + grade * lon + Math.max(r.rank, rail.rank) * 0.004 + 0.012, z]);
        }
        plates.push(q);
        levels.push(lc);
      }
    }
  }

  // ---- 橋 (川の中央を横切る区間) ----
  const bridges: Bridge[] = [];
  for (const r of net.roads) {
    let i0 = -1;
    // 川 (用水路は暗渠なので除く)
    const rivers = layout.waterways.filter((w) => !isChannel(w.kind));
    const inRiver = (i: number) => rivers.some((w) => distToLine(w.pts, r.x[i], r.z[i]) < WATER_SPEC[w.kind].bridgeR + 3);
    for (let i = 0; i <= r.n; i++) {
      const on = i < r.n && inRiver(i);
      if (on && i0 < 0) i0 = i;
      if (!on && i0 >= 0) {
        const a = Math.max(0, i0 - 1), b = Math.min(r.n - 1, i);
        const half = r.hw + r.sec.sidewalk + 0.45;
        const pieces: Bridge['pieces'] = [];
        for (const sd of [-1, 1]) for (let k = a; k < b; k++) {
          const o = sd * (half - 0.15), L = r.s[k + 1] - r.s[k], n = Math.max(1, Math.ceil(L / 2));
          const pt = (u: number) => [r.x[k] + (r.x[k + 1] - r.x[k]) * u - r.tz[k] * o, r.z[k] + (r.z[k + 1] - r.z[k]) * u + r.tx[k] * o];
          for (let q = 0; q < n; q++) {
            const u0 = q / n, u1 = (q + 1) / n, [ax, az] = pt(u0), [bx2, bz2] = pt(u1);
            if (net.onOtherRoad(r, (ax + bx2) / 2, (az + bz2) / 2, 1.5)) continue;
            pieces.push({ s: sd, k, u0, u1 });
            walls.push({ ax, az, bx: bx2, bz: bz2 });
          }
        }
        bridges.push({ road: r, i0: a, i1: b, half, pieces });
        i0 = -1;
      }
    }
  }

  // 跨線橋 (歩道のある道路の高架): 歩道の外に高欄。当たり判定は 橋の上の高さだけ (下を通る道路の車は ぶつからない)
  for (const r of net.roads) {
    if (r.sec.sidewalk <= 0) continue;
    let i = 0;
    while (i < r.n) {
      if (r.struct[i] !== 2) { i++; continue; }
      let j = i; while (j < r.n && r.struct[j] === 2) j++;
      const a = Math.max(0, i - 1), b = Math.min(r.n - 1, j), half = r.hw + r.sec.sidewalk + 0.45;
      const pieces: Bridge['pieces'] = [];
      for (const sd of [-1, 1]) for (let k = a; k < b; k++) {
        const o = sd * (half - 0.15);
        const ax = r.x[k] - r.tz[k] * o, az = r.z[k] + r.tx[k] * o, bx2 = r.x[k + 1] - r.tz[k] * o, bz2 = r.z[k + 1] + r.tx[k] * o;
        if (net.onOtherRoad(r, (ax + bx2) / 2, (az + bz2) / 2, 1.5)) continue;
        pieces.push({ s: sd, k, u0: 0, u1: 1 });
        const y = (r.h[k] + r.h[k + 1]) / 2;
        walls.push({ ax, az, bx: bx2, bz: bz2, y0: y - 1.5, y1: y + 2.5 });
      }
      bridges.push({ road: r, i0: a, i1: b, half, pieces, noDeck: true });
      i = j;
    }
  }

  return { buildings, lamps, poles, wires, signals, paint, plates, crossings, levels, bridges, walls };
}

/** 道路 a の区間 i と 道路 b の中心線の交点 */
function segCross(a: Road, i: number, b: Road): [number, number] | null {
  const ax = a.x[i], az = a.z[i], bx = a.x[i + 1], bz = a.z[i + 1];
  for (let j = 0; j < b.n - 1; j++) {
    const cx = b.x[j], cz = b.z[j], dx = b.x[j + 1], dz = b.z[j + 1];
    const den = (bx - ax) * (dz - cz) - (bz - az) * (dx - cx);
    if (Math.abs(den) < 1e-9) continue;
    const t = ((cx - ax) * (dz - cz) - (cz - az) * (dx - cx)) / den, u = ((cx - ax) * (bz - az) - (cz - az) * (bx - ax)) / den;
    if (t >= 0 && t <= 1 && u >= 0 && u <= 1) return [ax + (bx - ax) * t, az + (bz - az) * t];
  }
  return null;
}

/** x の南北の道路のうち z を通るもの (街路は 線路の街区で 北 sx・南 sxs に分かれる) */
function sxAt(byId: Map<string, Road>, x: number, z: number): Road | undefined {
  if (x === 0) return byId.get('avenue');
  for (const id of [`sx${x}`, `sxs${x}`]) {
    const r = byId.get(id);
    if (r && z >= Math.min(r.z[0], r.z[r.n - 1]) - 1 && z <= Math.max(r.z[0], r.z[r.n - 1]) + 1) return r;
  }
  return undefined;
}

/** 道路 r の (x, z) に いちばん近い点の 路面の高さ */
function levelAt(r: Road, x: number, z: number) {
  let best = Infinity, h = r.h[0];
  for (let i = 0; i < r.n; i++) { const d = (r.x[i] - x) ** 2 + (r.z[i] - z) ** 2; if (d < best) { best = d; h = r.h[i]; } }
  return h;
}

