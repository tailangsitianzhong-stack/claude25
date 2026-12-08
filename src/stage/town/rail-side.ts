/**
 * 線路ぎわの設備のデータ (three.js 非依存): 架線柱、潮見駅 (相対式 2 面 2 線のホーム・屋根・跨線橋・駅舎)、当たり判定。
 * 線路の座標: s = 線路の距離、lat = 線路の中心線からの横位置 (+ = 南)。左側通行: +s の電車は北側 (lat −1.9)、−s の電車は南側 (+1.9)。
 */
import { SCALE } from '../scale';
import type { Road, RoadNetwork, Wall } from '../roads';
import type { LevelCrossing } from './blocks';
import { railFrame } from './rail-profile';
import type { LanePlan } from './trains';
import type { SiteMap } from './site-map';

export const POLE_SPACING = 40;
export const WIRE_H = 5.1;           // 接触線の高さ (レールの頭から)。パンタグラフのすり板は 5.11 m
export const ARM_H = 6.5;            // 架線柱の腕 (吊架線の高さ)
export const PLAT = { len: 90, width: 3.2, h: 0.95, edge: SCALE.rail.trackSpacing / 2 + 1.475 + 0.55 };   // ホーム: 長さ・幅・高さ (レールの頭から)・線路の中心から縁まで
export const FOOT = { off: 24, deck: 7.9, w: 2.4, stairRun: 14, stairW: 1.8 };   // 跨線橋: 駅の中心からの距離・床面の高さ (レールの頭から)・幅・階段の長さ
export const HOUSE = { s: 0, latIn: -8.6, latOut: -14.6, len: 12, h: 4.2 };

/** 柵 (B2): 線路の中心線から 8.0 m (ホームの外・跨線橋の柱の外・建物の手前)。高さ 1.8 m の金網。柱は 2.5 m おき */
export const FENCE = { lat: 8.0, h: 1.8, step: 2.5 };
/** 柵の 1 本ぶんの連続した区間 (柱の線路の距離 s が 小さい順)。両端は踏切・跨線橋・駅舎・切土で切れた所 */
export interface FenceRun { side: 1 | -1; s: number[] }

export interface Platform { dir: 1 | -1; s0: number; s1: number; lat0: number; lat1: number }
export interface RailSide {
  rail: Road;
  stationS: number;
  stationX: number; stationZ: number;
  platforms: Platform[];
  poles: number[];
  /** 踏切 (道路の上) の線路上の範囲 [s0, s1] (架線柱は置かない) */
  zones: [number, number][];
  fence: FenceRun[];
  walls: Wall[];
  /** 線の横位置 (4 線の駅のある地図)。なければ 複線のまま */
  lanes?: LanePlan;
  /** 瑞都駅 (C6): 高架の 島式 2 面 4 線。あれば 潮見駅の形 (相対式ホーム・跨線橋・駅舎) は 作らない */
  city?: { name: string; kana: string; roman: string };
  /** 広い高架の床 (駅) の柱: 線路の距離 s と横位置 */
  piers?: { s: number; lat: number }[];
}

export function planRailSide(net: RoadNetwork, levels: LevelCrossing[], station: { x: number; z: number }, ground: (x: number, z: number) => number, site: SiteMap): RailSide | null {
  const rail = net.roads.find((r) => r.type === 'railway');
  if (!rail) return null;
  const L = rail.s[rail.n - 1];
  // 駅の位置: 線路の上で 地点 (station) にいちばん近い s
  let best = 0, bd = Infinity;
  for (let s = 0; s <= L; s += 1) { const f = railFrame(rail, s); const d = Math.hypot(f.x - station.x, f.z - station.z); if (d < bd) { bd = d; best = s; } }
  const stationS = best, sf = railFrame(rail, stationS);
  // 踏切の範囲 (板の長さ + 柱の余裕)
  const zones: [number, number][] = [];
  for (const lc of levels) {
    const sinA = Math.max(0.5, Math.abs(lc.tx * lc.rz - lc.tz * lc.rx));
    const w = (lc.road.hw + lc.road.sec.sidewalk + 0.3) / sinA + 3;
    zones.push([lc.railS - w, lc.railS + w]);
  }
  const poles: number[] = [];
  for (let s = POLE_SPACING / 2; s < L - 12; s += POLE_SPACING) {
    if (zones.some(([a, b]) => s > a && s < b)) continue;
    if (Math.abs(s - (stationS + FOOT.off)) < 3) continue;
    // 跨線橋 (線路の上を越える道路) の下と そのそば 4 m には立てない
    const f = railFrame(rail, s), y = rail.h[f.i];
    let over = false;
    net.forEachNear(f.x, f.z, 40, (o, k, t, d) => { if (!over && o !== rail && d <= o.hw + o.sec.sidewalk + 4 && o.level(k, t) > y + 3) over = true; });
    if (over) continue;
    poles.push(s);
  }
  const platforms: Platform[] = [
    { dir: 1, s0: stationS - PLAT.len / 2, s1: stationS + PLAT.len / 2, lat0: -PLAT.edge, lat1: -PLAT.edge - PLAT.width },
    { dir: -1, s0: stationS - PLAT.len / 2, s1: stationS + PLAT.len / 2, lat0: PLAT.edge, lat1: PLAT.edge + PLAT.width },
  ];
  // 当たり判定
  const walls: Wall[] = [];
  const rect = (s0: number, s1: number, lat0: number, lat1: number) => {
    const P = (s: number, lat: number) => { const f = railFrame(rail, s); return [f.x - f.tz * lat, f.z + f.tx * lat] as const; };
    const a = P(s0, lat0), b = P(s1, lat0), c = P(s1, lat1), d = P(s0, lat1);
    for (const [p, q] of [[a, b], [b, c], [c, d], [d, a]] as const) walls.push({ ax: p[0], az: p[1], bx: q[0], bz: q[1] });
  };
  for (const p of platforms) rect(p.s0, p.s1, p.lat0, p.lat1);
  rect(stationS + HOUSE.s - HOUSE.len / 2, stationS + HOUSE.s + HOUSE.len / 2, HOUSE.latIn, HOUSE.latOut);
  for (const s of poles) rect(s - 0.25, s + 0.25, -0.25, 0.25);
  // 跨線橋の柱 (線路の間と ホームの外側)
  const fs = stationS + FOOT.off;
  for (const lat of [0, -PLAT.edge - PLAT.width - 0.2, PLAT.edge + PLAT.width + 0.2]) rect(fs - 0.35, fs + 0.35, lat - 0.35, lat + 0.35);
  void sf;
  // ---- 柵 ----
  // 踏切の範囲・駅舎の北 (駅舎の壁が柵のかわり)・切土 (地面がレールより 2 m 以上高い所は 地形が壁) では 切る。
  // ほかは 地面の分類 (site-map の PLACE.railFence): 道路・跨線橋の下・川や水路・海・敷地・段・建物・PA などの上には 立てない
  const fence: FenceRun[] = [];
  const open = (s: number, side: number) => {
    if (zones.some(([a, b]) => s > a - FENCE.step * 0.5 && s < b + FENCE.step * 0.5)) return false;
    if (side < 0 && Math.abs(s - stationS - HOUSE.s) < HOUSE.len / 2 + 1.2) return false;
    const f = railFrame(rail, s), x = f.x - f.tz * side * FENCE.lat, z = f.z + f.tx * side * FENCE.lat, y = rail.h[f.i];
    if (ground(x, z) > y + 2.0) return false;
    return site.ok('railFence', x, z, { own: rail, y: ground(x, z) });
  };
  for (const side of [-1, 1] as const) {
    let cur: FenceRun | null = null;
    for (let s = FENCE.step; s < L - FENCE.step; s += FENCE.step) {
      if (!open(s, side)) { cur = null; continue; }
      if (!cur) { cur = { side, s: [] }; fence.push(cur); }
      cur.s.push(s);
    }
  }
  const fl = fence.filter((r) => r.s.length >= 2);
  for (const r of fl) for (let k = 1; k < r.s.length; k++) {
    const P = (s: number) => { const f = railFrame(rail, s); return [f.x - f.tz * r.side * FENCE.lat, f.z + f.tx * r.side * FENCE.lat] as const; };
    const a = P(r.s[k - 1]), b = P(r.s[k]), y = rail.h[railFrame(rail, r.s[k]).i];
    walls.push({ ax: a[0], az: a[1], bx: b[0], bz: b[1], y0: y - 1.5, y1: y + 2.5 });
  }
  return { rail, stationS, stationX: sf.x, stationZ: sf.z, platforms, poles, zones, fence: fl, walls };
}
