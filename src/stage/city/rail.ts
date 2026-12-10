/**
 * 瑞都の鉄道 (C6): 潮見から 東の山のトンネルを抜けて 街を東西に 高架で横切り、西の丘のトンネルへ。
 * 街の中は 大幹線 (z = 360、中央分離帯 6 m) の真上を 地面から 8.5 m の高架で通る (柱は 中央分離帯に立つ。街区は削らない)。
 * 都心環状線 (高架) と 中央通りの跨道橋を越える所は 高くする (下の道路から 6.7 m 以上)。x = 270 (街路 x = 180 と 幹線 x = 360 の間) に
 * 高架の大きな駅「瑞都駅」、南の歩道の外に 駅ビル。
 *
 *   瑞都駅 (島式 2 面 4 線):   外側の線 (各駅停車が止まる) | ホーム | 内側の線 (快速は通過) × 2 | ホーム | 外側の線
 *
 * 線路の東の端 (地図の端・トンネルの中) は 潮見の線路の西の端と 高さ・向きを そろえる (山の中で 1 本の線路に つながる)。
 * three.js に依存しない。
 */
import { catmull, cumLength, sstep, type P2 } from '../geom';
import { SCALE, SECTIONS, sectionWidth } from '../scale';
import type { RoadDef } from '../roads';
import { structOf } from '../town/layout';
import { railFrame } from '../town/rail-profile';
import { POLE_SPACING, type Platform, type RailSide } from '../town/rail-side';
import type { TownStage } from '../town/index';
import type { Building } from '../town/blocks';
import { boxWalls, type Extras } from '../town/extras';
import type { Wall } from '../roads';

/** 潮見の線路の 西の端 (トンネルの坑口): レールの面の高さと 東向きの向き。山の中で 瑞都の東の端と つながる */
export const SHIOMI_WEST_END = { h: 20.4, tx: 0.998, tz: -0.07 };

/** 線路の通る z (街の中は まっすぐ)、駅の中心の x */
export const RAIL_Z = 360, STATION_X = 270;
/** 線路 (道路) の半幅 (3.8 + 路肩 0.5) */
export const RAIL_HW = 4.3;

/** 駅の形 (線路の距離 s で 駅の中心からの位置) */
export const CSTATION = {
  /** ホームの長さ (編成 80 m + 余裕) */
  platLen: 100,
  /** 分かれ目 (ポイント): 中心から inner..outer の間で 外側の線へ 横へずれる */
  turnIn: 60, turnOut: 185,
  /** 外側の線の 線路の中心線からの位置 */
  outer: 13.95,
  /** ホーム (島式) の内側の縁・外側の縁 */
  platIn: SCALE.rail.trackSpacing / 2 + 2.025, platOut: 13.95 - 2.025,
  platH: 0.95,
  /** 高架の駅の床 (線路の外側 3 m まで) */
  deckPad: 3.2,
  /** 駅ビル (線路の南、大幹線の歩道の外): 横位置 lat0..lat1、s の範囲 (中心から)、階数。1・2 階が 改札とコンコース */
  bldg: { lat0: 26, lat1: 64, len: 116, floors: 14 },
  /** 床から 駅ビルへの 連絡通路 (屋根つき): s の幅 */
  bridgeW: 14,
};

/** 外側の線の 横へのずれ (0 = 本線、1 = 外側の線)。駅の中心からの距離 d で */
export const turnout = (d: number) => 1 - sstep(CSTATION.turnIn, CSTATION.turnOut, Math.abs(d));

/** 外側の線の 線路の中心線からの横位置 (駅の中心からの距離 d で)。本線は trackSpacing / 2 */
export const outerLat = (d: number) => SCALE.rail.trackSpacing / 2 + (CSTATION.outer - SCALE.rail.trackSpacing / 2) * turnout(d);
/** 高架の床の半幅: 本線の高架 (hw + 0.8) か、外側の線 + deckPad の広い方 */
export const deckHalf = (d: number) => Math.max(RAIL_HW + 0.8, outerLat(d) + CSTATION.deckPad);
/** 高架の柱 (中央分離帯に 1 本、上に 床の幅の 横梁): 線路の向きの半分の長さ・横の半分の幅 */
export const PIER = { hl: 1.1, hw: 1.1, stationHl: 1.3, stationHw: 1.8, line: 30, station: 22 };

/** 線路の床の下の 道路からの高さ (レールの面から): 床の下の梁 2.0 m + 空き 4.7 m */
export const RAIL_OVER = 6.7;

/**
 * 鉄道の道路定義 (id 'rail')。高さ: 駅 (x 200..340) は 地面 +8.5 m の水平、環状線へ向けて上がり、東の端は 潮見に合わせる。
 * 下を通る道路 (others: 先に作った道路) から RAIL_OVER 以上になるよう 持ち上げ、勾配 2.2% 以内に ならす
 */
export function buildCityRail(nat: (x: number, z: number) => number, basin: (x: number, z: number) => number, others: RoadDef[] = []): RoadDef {
  const end = SHIOMI_WEST_END, L = 600;
  // 街の中 (x −1460..1460) は 大幹線の真上を まっすぐ (Catmull-Rom は 前後 4 点が一直線なら 直線)
  const mid: P2[] = []; for (let x = -1580; x <= 1580; x += 120) mid.push([x, RAIL_Z]);
  const ctrl: P2[] = [[-2490, 440], [-2050, 420], [-1780, 372], ...mid, [1900, RAIL_Z - 6], [1900 + end.tx * L, RAIL_Z - 6 + end.tz * L]];
  // 端の区間の向きを 潮見に合わせる: 最後の 2 点を その向きの直線に
  const raw = catmull(ctrl, 4);
  const cut = raw.findIndex(([x]) => x > 1900);
  const pts: P2[] = raw.slice(0, cut);
  const [ax, az] = pts[pts.length - 1];
  const tail = Math.ceil((2490 - ax) / end.tx / 4);
  for (let k = 1; k <= tail; k++) pts.push([ax + end.tx * 4 * k, az + end.tz * 4 * k]);
  while (pts[pts.length - 1][0] > 2492) pts.pop();
  const n = pts.length, cum = cumLength(pts);
  // 1) 下書き: 折れ線
  const lin = (x: number, a: number, b: number, ha: number, hb: number) => ha + (hb - ha) * Math.max(0, Math.min(1, (x - a) / (b - a)));
  const F0 = STATION_X - 70, F1 = STATION_X + 70;
  const g0 = basin(STATION_X, RAIL_Z), lo = g0 + 8.5, hi = g0 + 17.5;
  let h = pts.map(([x]) => {
    if (x >= F1) return x < 1020 ? lin(x, F1, 960, lo, hi) : lin(x, 1020, 1680, hi, end.h);
    if (x <= F0) return x > -1020 ? lin(x, F0, -960, lo, hi) : lin(x, -1020, -1500, hi, 25);
    return lo;
  });
  // 2) 下を通る道路から RAIL_OVER (+ 丸めの余裕 0.4 m) 以上。トンネルの中 (地面が 5 m 以上 上) は 見ない
  const need = new Float64Array(n).fill(-Infinity);
  for (const o of others) {
    const sec = SECTIONS[o.type], reach = sectionWidth(sec) / 2 + sec.sidewalk + 17.5;
    for (let k = 0; k < o.pts.length; k++) {
      const [ox, oz] = o.pts[k];
      for (let i = 0; i < n; i++) {
        const dx = pts[i][0] - ox; if (dx > reach || dx < -reach) continue;
        const dz = pts[i][1] - oz; if (dz > reach || dz < -reach) continue;
        if (dx * dx + dz * dz > reach * reach || nat(pts[i][0], pts[i][1]) > h[i] + 5) continue;
        need[i] = Math.max(need[i], o.hs[k] + RAIL_OVER + 0.4);
      }
    }
  }
  h = h.map((v, i) => Math.max(v, need[i]));
  // 3) 勾配 2.2% 以内 (持ち上げるだけ)。駅の水平の所は その中の最高に そろえて もう一度
  const G = 0.022;
  const spread = () => {
    for (let i = 1; i < n; i++) h[i] = Math.max(h[i], h[i - 1] - G * (cum[i] - cum[i - 1]));
    for (let i = n - 2; i >= 0; i--) h[i] = Math.max(h[i], h[i + 1] - G * (cum[i + 1] - cum[i]));
  };
  spread();
  const flat = pts.map(([x], i) => (x > F0 && x < F1 ? i : -1)).filter((i) => i >= 0), top = Math.max(...flat.map((i) => h[i]));
  for (const i of flat) h[i] = top;
  spread();
  // 4) 丸める (±20 m の移動平均を 2 回)。端の高さは そのまま
  for (let it = 0; it < 2; it++) h = h.map((_, i) => { let s = 0, c = 0; for (let k = Math.max(0, i - 8); k < Math.min(n, i + 9); k++) if (Math.abs(cum[k] - cum[i]) <= 20) { s += h[k]; c++; } return s / c; });
  h[n - 1] = end.h; h[n - 2] = end.h;
  return { id: 'rail', name: '瑞都線 (鉄道)', type: 'railway', pts, hs: h, struct: structOf(pts, h, nat) };
}

/** 駅の中心の s (線路の道路の上で x = STATION_X の所) */
export function stationS(r: { n: number; x: ArrayLike<number>; s: ArrayLike<number> }) {
  let best = 0, bd = Infinity;
  for (let i = 0; i < r.n; i++) { const d = Math.abs(r.x[i] - STATION_X); if (d < bd) { bd = d; best = i; } }
  return r.s[best];
}

/** 電車の走る線の横位置: 本線は ±1.9 m、外側の線 (lane 1) は 駅で ±13.95 m */
export function cityLanes(S: number) {
  const inner = SCALE.rail.trackSpacing / 2;
  return (dir: 1 | -1, lane: 0 | 1, s: number) => -dir * (inner + (lane ? (CSTATION.outer - inner) * turnout(s - S) : 0));
}

/** 駅ビルの敷地 (敷地の選別に使う円)。線路は 大幹線の上なので ほかは 削らない */
export function railKeepOut(): { x: number; z: number; r: number }[] {
  const out: { x: number; z: number; r: number }[] = [], B = CSTATION.bldg;
  for (let x = STATION_X - B.len / 2 + 10; x <= STATION_X + B.len / 2 - 10; x += 16) for (let lat = B.lat0 + 8; lat <= B.lat1 - 6; lat += 12) out.push({ x, z: RAIL_Z + lat, r: 10 });
  return out;
}

/** 瑞都の線路ぎわ: 架線柱 (トンネルの中は なし)・島式ホーム 2 面・線の横位置 */
export function cityRailSide(st: TownStage): RailSide | null {
  const rail = st.net.roads.find((r) => r.type === 'railway');
  if (!rail) return null;
  const L = rail.s[rail.n - 1], S = stationS(rail), f = railFrame(rail, S);
  const poles: number[] = [];
  for (let s = POLE_SPACING / 2; s < L - 12; s += POLE_SPACING) if (rail.struct[railFrame(rail, s).i] !== 1) poles.push(s);
  const C = CSTATION, h = C.platLen / 2;
  const platforms: Platform[] = [
    { dir: 1, s0: S - h, s1: S + h, lat0: -C.platIn, lat1: -C.platOut },
    { dir: -1, s0: S - h, s1: S + h, lat0: C.platIn, lat1: C.platOut },
  ];
  // 高架の柱: 30 m おき (駅のまわりは 22 m)。道路の車道・歩道には立てない (中央分離帯は よい)。下の地面から 2.5 m 以上の所だけ
  const piers: { s: number; lat: number }[] = [], walls: Wall[] = [], hf = st.terrain.hf;
  const free = (x: number, z: number, hl: number, hw: number, y: number) => {
    // 道路ごとに 最も近い区間で 判定する
    const best = new Map<object, { o: typeof rail; k: number; t: number; d: number }>();
    st.net.forEachNear(x, z, 60, (o, k, t, dist) => {
      if (o === rail) return;
      const b = best.get(o);
      if (!b || dist < b.d) best.set(o, { o, k, t, d: dist });
    });
    const R = Math.hypot(hl, hw);
    for (const { o, k, t, d } of best.values()) {
      const med = o.sec.median / 2;
      if (d > o.hw + o.sec.sidewalk + R + 0.3) continue;
      if (med > 0 && d < med - R - 0.15 && (o.struct[k] === 2 || Math.abs(o.level(k, t) - y) < 3)) continue;   // 中央分離帯の中 (跨道橋は 分離帯の すき間を 柱が通る)
      return false;
    }
    return true;
  };
  let i = 0;
  while (i < rail.n) {
    if (rail.struct[i] !== 2) { i++; continue; }
    let j = i; while (j < rail.n && rail.struct[j] === 2) j++;
    for (let s = rail.s[i] + 12; s < rail.s[j - 1] - 8;) {
      const near = Math.abs(s - S) < C.turnOut + 20, hl = near ? PIER.stationHl : PIER.hl, hw = near ? PIER.stationHw : PIER.hw;
      const q = railFrame(rail, s), g = hf.sample(q.x, q.z), top = rail.h[q.i] - 2.0;
      if (top - g >= 2.5 && free(q.x, q.z, hl, hw, g)) {
        piers.push({ s, lat: 0 });
        boxWalls(walls, q.x, q.z, hl, hw, g, Math.atan2(q.tz, q.tx));
      }
      s += near ? PIER.station : PIER.line;
    }
    i = j;
  }
  return { rail, stationS: S, stationX: f.x, stationZ: f.z, platforms, poles, zones: [], fence: [], walls, piers, lanes: cityLanes(S), city: { name: '瑞都', kana: 'ずいと', roman: 'Zuito' } };
}

/** 駅の建物 (瑞都駅): 線路の南、大幹線の歩道の外に 駅ビル (14 階、1・2 階は 改札とコンコース)。街の追加 (extras) から呼ぶ */
export function addStationBuildings(st: TownStage, ex: Extras) {
  const rail = st.net.roads.find((r) => r.type === 'railway');
  if (!rail) return;
  const hf = st.terrain.hf, B = CSTATION.bldg, S = stationS(rail), f = railFrame(rail, S);
  const x0 = f.x - B.len / 2, x1 = f.x + B.len / 2, z0 = f.z + B.lat0, z1 = f.z + B.lat1;
  const g = [x0, x1].flatMap((x) => [z0, z1].map((z) => hf.sample(x, z))), lo = Math.min(...g), fh = 3.8;
  const bld: Building = { x0, z0, x1, z1, y0: lo - 0.3, y1: Math.max(...g) + B.floors * fh + 0.6, floors: B.floors, fh, kind: 'office', shop: true, roof: 'flat', ridgeX: true, wall: 0xc9ced4, roofColor: 0x6c6f74, seed: 12 };
  st.town.buildings.push(bld);
  ex.walls.push({ ax: x0, az: z0, bx: x1, bz: z0 }, { ax: x1, az: z0, bx: x1, bz: z1 }, { ax: x1, az: z1, bx: x0, bz: z1 }, { ax: x0, az: z1, bx: x0, bz: z0 });
  const col = '#1f5fa8';
  // 看板: 屋上の近く (北 = 線路側、南)、北の入口の上
  ex.signs.push({ x: f.x, y: bld.y1 - 4.5, z: z0 - 0.15, nx: 0, nz: -1, w: 30, h: 5.5, text: '瑞都駅', sub: 'ZUITO STATION', color: col });
  ex.signs.push({ x: f.x, y: bld.y1 - 4.5, z: z1 + 0.15, nx: 0, nz: 1, w: 30, h: 5.5, text: '瑞都駅', sub: 'ZUITO STATION', color: col });
  ex.signs.push({ x: f.x - 30, y: lo + 4.6, z: z0 - 0.15, nx: 0, nz: -1, w: 14, h: 2.2, text: '瑞都駅', sub: '中央口', color: col });
  ex.signs.push({ x: f.x + 34, y: lo + 4.6, z: z0 - 0.15, nx: 0, nz: -1, w: 14, h: 2.2, text: '駅ビル', sub: 'ZUITO TERRACE', color: col });
}
