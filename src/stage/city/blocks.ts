/**
 * 瑞都の街区 (C4)。格子の 1 区画ごとに 地区を決めて 敷地を割り付ける。
 *
 *  core   (都心): 超高層 150〜300 m。台座 (店の入った低層) の上に 段つき・先細りの本体、冠、アンテナ。
 *                  1 区画に 1 棟 + 広場、2 棟 (ツイン)、1 棟 + 低い別棟 のどれか
 *  office (業務地): 高層 60〜150 m を 区画の 4 分の 1 ずつに (広場・駐車場をまじえる)
 *  shop   (商業地): 第 2 スクランブルのまわり。間口の広い 6〜11 階の商業ビルの並び、百貨店
 *  bay    (湾岸): タワーマンション 95〜165 m と 8〜14 階の板状マンション、公園
 *  それ以外は ふつうの割り付け (中層・住宅)
 */
import { clamp, mulberry32 } from '../geom';
import type { Lot } from '../town/layout';
import type { BlockCtx } from '../town/mapdef';
import type { CrownKind, TowerSkin, TowerSpec } from '../town/tower';
import { PODIUM_FH, towerParts, towerTop } from '../town/tower';

export type District = 'core' | 'office' | 'shop' | 'bay';

/** 第 2 スクランブル (商業地の中心) */
const SHOP_C: [number, number] = [-400, -200];
/** 都心の中心 (超高層の最も高い所) */
const CORE_C: [number, number] = [100, 0];
/** 歩行者天国 (C5): 北大通り (z −360) と その南の街路 (z −180) の間の 3 区画 (x −720〜−180) を 東西に抜ける。真ん中の区画は アーケード */
const PROMENADE = { name: '瑞都中央商店街', x0: -700, x1: -200, z0: -300, z1: -230, w: 14, arcadeX: -452 };
export const CITY_DISTRICT = { SHOP_C, SHOP_R: 260, CORE_C, CORE_R: 620, OFFICE_R: 960, BAY_Z: -720, PROMENADE };
/** ランドマーク (約 300 m): 中央交差点の北西の区画 */
const LANDMARK: [number, number] = [-90, -90];

export function cityDistrict(x: number, z: number): District | null {
  const D = CITY_DISTRICT;
  if (Math.hypot(x - SHOP_C[0], z - SHOP_C[1]) < D.SHOP_R) return 'shop';
  const d = Math.hypot(x - CORE_C[0], (z - CORE_C[1]) * 1.15);
  if (d < D.CORE_R) return 'core';
  if (d < D.OFFICE_R) return 'office';
  if (z < D.BAY_Z && Math.abs(x) < 1300) return 'bay';
  return null;
}

type Rnd = () => number;
type Rect = [number, number, number, number];
const W = (r: Rect) => r[2] - r[0], H = (r: Rect) => r[3] - r[1];
const pick = <T,>(rnd: Rnd, xs: [T, number][]): T => { let u = rnd() * xs.reduce((s, x) => s + x[1], 0); for (const [v, w] of xs) { u -= w; if (u <= 0) return v; } return xs[xs.length - 1][0]; };

/** 長方形を 長い方の向きに 2 つに (すき間 gap)。f = 1 つ目の割合 */
function split(r: Rect, f: number, gap: number): [Rect, Rect] {
  if (W(r) >= H(r)) { const x = r[0] + (W(r) - gap) * f; return [[r[0], r[1], x, r[3]], [x + gap, r[1], r[2], r[3]]]; }
  const z = r[1] + (H(r) - gap) * f; return [[r[0], r[1], r[2], z], [r[0], z + gap, r[2], r[3]]];
}
/** 2 × 2 (小さい区画は 2 × 1) */
function quads(r: Rect, gap: number): Rect[] {
  const [a, b] = split(r, 0.5, gap);
  if (Math.min(W(r), H(r)) < 90) return [a, b];
  const swap = (q: Rect): [Rect, Rect] => { if (W(q) >= H(q)) { const x = q[0] + (W(q) - gap) / 2; return [[q[0], q[1], x, q[3]], [x + gap, q[1], q[2], q[3]]]; } const z = q[1] + (H(q) - gap) / 2; return [[q[0], q[1], q[2], z], [q[0], z + gap, q[2], q[3]]]; };
  return [...swap(a), ...swap(b)];
}
const inset = (r: Rect, d: number): Rect => [r[0] + d, r[1] + d, r[2] - d, r[3] - d];

/**
 * 本体の段: 高さ (m) を 階に分け、上へ行くほど 後退する。tiers = 段の数
 */
function tiersFor(floors: number, n: number, side: number, rnd: Rnd): [number, number][] {
  const out: [number, number][] = [];
  const share = n === 1 ? [1] : n === 2 ? [0.62, 0.38] : [0.48, 0.3, 0.22];
  let used = 0;
  share.forEach((s, k) => {
    const f = k === n - 1 ? floors - used : Math.max(4, Math.round(floors * s));
    used += f;
    out.push([f, k === 0 ? 0 : clamp(side * (0.07 + rnd() * 0.06), 2.5, 7)]);
  });
  return out;
}

interface Opt { skin: TowerSkin; fh: number; podium: number; height: number; crown?: CrownKind; antenna?: number; tiers?: number; chamfer?: number; taper?: number }
/** 本体 body (台座 lot の中) で 高さ height の超高層 */
function tower(rnd: Rnd, body: Rect, o: Opt): TowerSpec {
  const side = Math.min(W(body), H(body));
  const crown = o.crown ?? pick<CrownKind>(rnd, o.skin === 'res' ? [['flat', 3], ['lantern', 2], ['stepped', 1]] : [['flat', 2], ['stepped', 3], ['spire', 1.5], ['slant', 1.5], ['lantern', 2]]);
  const crownH = crown === 'flat' ? 4.5 : crown === 'stepped' ? o.fh * 5.5 : crown === 'spire' ? 3 + Math.max(12, side * 0.7) : crown === 'slant' ? 3 + Math.max(10, side * 0.45) : 9;
  const floors = Math.max(8, Math.round((o.height - o.podium * PODIUM_FH - crownH) / o.fh));
  const n = o.tiers ?? (floors < 25 ? 1 + (rnd() < 0.4 ? 1 : 0) : 1 + Math.floor(rnd() * 3));
  const chamfer = o.chamfer ?? (rnd() < 0.35 ? side * (0.08 + rnd() * 0.08) : 0);
  const taper = o.taper ?? (crown !== 'slant' && rnd() < 0.3 ? side * (0.05 + rnd() * 0.05) : 0);
  const t: TowerSpec = { skin: o.skin, podium: o.podium, body, tiers: tiersFor(floors, n, side, rnd), chamfer, taper, crown, antenna: o.antenna ?? (rnd() < 0.3 ? 12 + rnd() * 25 : 0), fh: o.fh };
  // 冠の実際の高さ (先細りの後の大きさで決まる) に合わせて 最上段の階数を直す
  const top = t.tiers[t.tiers.length - 1];
  for (let k = 0; k < 40; k++) {
    const h = towerTop(towerParts({ ...t, ground: 0 }, { x0: body[0], z0: body[1], x1: body[2], z1: body[3] }));
    if (h < o.height - o.fh * 0.6) top[0]++; else if (h > o.height + o.fh * 0.6 && top[0] > 4) top[0]--; else break;
  }
  return t;
}

/** 長方形 r の中に 縦横比を抑えた本体 (side は 短い辺の上限) を 置く。off: 中心からのずれ (−1..1) */
function bodyIn(r: Rect, side: number, ratio: number, ox: number, oz: number): Rect {
  const longX = W(r) >= H(r);
  let w = Math.min(W(r), longX ? side * ratio : side), d = Math.min(H(r), longX ? side : side * ratio);
  w = Math.max(10, w); d = Math.max(10, d);
  const cx = (r[0] + r[2]) / 2 + ox * (W(r) - w) / 2, cz = (r[1] + r[3]) / 2 + oz * (H(r) - d) / 2;
  return [cx - w / 2, cz - d / 2, cx + w / 2, cz + d / 2];
}

export function planCityBlock(ctx: BlockCtx): boolean {
  const cx = (ctx.x0 + ctx.x1) / 2, cz = (ctx.z0 + ctx.z1) / 2;
  const dist = cityDistrict(cx, cz);
  if (!dist) return false;
  const rnd = mulberry32(90001 + ctx.a * 977 + ctx.b * 131);
  const R: Rect = [ctx.x0, ctx.z0, ctx.x1, ctx.z1];
  const out: Lot[] = [];
  const lot = (r: Rect, o: Partial<Lot> = {}) => out.push({ x: r[0], z: r[1], w: W(r), d: H(r), floors: 0, zone: ctx.zone, ...o });
  const ok = (r: Rect) => ctx.clear(r[0], r[1], r[2], r[3]);
  /** 広場: 舗装の敷地 + 植え込みの木 */
  const plaza = (r: Rect, trees = true) => {
    if (W(r) < 4 || H(r) < 4) return;
    const rr = Math.min(W(r), H(r)) / 2 - 3;
    if (trees && rr > 5) ctx.layout.groves.push({ x: (r[0] + r[2]) / 2, z: (r[1] + r[3]) / 2, r: rr, d: 0.35 });   // 芝生と木
    else lot(r, { use: 'yard' });                                                                                    // 舗装の広場
  };

  if (dist === 'core') {
    if (!ok(R)) return false;
    const d = Math.hypot(cx - CORE_C[0], (cz - CORE_C[1]) * 1.15) / CITY_DISTRICT.CORE_R;
    const hmax = 160 + 125 * Math.pow(clamp(1 - d, 0, 1), 0.8);
    /** 都心の高さ: 150 m 〜 hmax (k = 0..1) */
    const hk = (k: number) => 150 + (hmax - 150) * k;
    const landmark = Math.abs(cx - LANDMARK[0]) < 60 && Math.abs(cz - LANDMARK[1]) < 60;
    const skin = (): TowerSkin => (rnd() < 0.72 ? 'glass' : 'office');
    const u = landmark ? 0 : rnd();
    if (u < 0.45) {
      // 1 棟 + 広場 (区画の 1 辺に沿って)
      const pw = 14 + rnd() * 14, side = Math.floor(rnd() * 4);
      const pod: Rect = [...R], pz: Rect = [...R];
      if (side === 0) { pod[0] += pw; pz[2] = R[0] + pw - 3; } else if (side === 1) { pod[2] -= pw; pz[0] = R[2] - pw + 3; }
      else if (side === 2) { pod[1] += pw; pz[3] = R[1] + pw - 3; } else { pod[3] -= pw; pz[1] = R[3] - pw + 3; }
      const s = clamp(Math.min(W(pod), H(pod)) * (landmark ? 0.5 : 0.42 + rnd() * 0.1), 36, landmark ? 64 : 58);
      const body = bodyIn(inset(pod, 8), s, 1 + rnd() * 0.4, (rnd() - 0.5) * 0.6, (rnd() - 0.5) * 0.6);
      const t = landmark
        ? tower(rnd, body, { skin: 'glass', fh: 4.0, podium: 5, height: 296, crown: 'spire', antenna: 40, tiers: 3, chamfer: 9, taper: 4 })
        : tower(rnd, body, { skin: skin(), fh: 4.0, podium: 3 + Math.floor(rnd() * 4), height: hk(0.5 + rnd() * 0.5) });
      lot(pod, { tower: t }); plaza(pz);
    } else if (u < 0.8) {
      // ツイン: 長い方に 2 つ。間は 広場
      const [a, b] = split(R, 0.5, 14);
      const h = hk(0.3 + rnd() * 0.5), sk = skin(), cr = pick<CrownKind>(rnd, [['stepped', 1], ['slant', 1], ['lantern', 1], ['flat', 1]]);
      for (const [k, r] of [a, b].entries()) {
        const s = clamp(Math.min(W(r), H(r)) * 0.62, 28, 48);
        const body = bodyIn(inset(r, 5), s, 1.15, 0, 0);
        lot(r, { tower: tower(rnd, body, { skin: sk, fh: 4.0, podium: 2 + Math.floor(rnd() * 2), height: k ? Math.max(150, h * (0.86 + rnd() * 0.14)) : h, crown: cr, chamfer: 0 }) });
      }
      plaza(W(R) >= H(R) ? [a[2] + 1, R[1], b[0] - 1, R[3]] : [R[0], a[3] + 1, R[2], b[1] - 1], false);
    } else {
      // 1 棟 + 低い別棟 (店舗・ホール)
      const [a, b] = split(R, 0.58, 10);
      const s = clamp(Math.min(W(a), H(a)) * 0.6, 32, 54);
      lot(a, { tower: tower(rnd, bodyIn(inset(a, 6), s, 1.2, 0, 0), { skin: skin(), fh: 4.0, podium: 2 + Math.floor(rnd() * 3), height: hk(0.4 + rnd() * 0.6) }) });
      const [b1, b2] = split(b, 0.62, 6);
      lot(b1, { kind: 'office', floors: 3 + Math.floor(rnd() * 4), shop: true });
      plaza(b2);
    }
  } else if (dist === 'office') {
    const d = (Math.hypot(cx - CORE_C[0], (cz - CORE_C[1]) * 1.15) - CITY_DISTRICT.CORE_R) / (CITY_DISTRICT.OFFICE_R - CITY_DISTRICT.CORE_R);
    const cells = quads(R, 10);
    cells.forEach((q) => {
      const u = rnd();
      if (!ok(q)) {                                   // 道路などにかかる: 半分にして 中層を試す
        for (const h of split(q, 0.5, 4)) if (ok(inset(h, 1))) lot(inset(h, 1), { kind: 'office', floors: 5 + Math.floor(rnd() * 6), shop: rnd() < 0.6 });
        return;
      }
      if (u < 0.72) {
        const h = 60 + 95 * clamp(1 - d, 0, 1) * (0.45 + rnd() * 0.55);
        const s = clamp(Math.min(W(q), H(q)) * (0.7 + rnd() * 0.25), 22, 44);
        const pod = rnd() < 0.5 ? 1 + Math.floor(rnd() * 2) : 0;
        const body = pod ? bodyIn(inset(q, 4), s, 1.3, (rnd() - 0.5), (rnd() - 0.5)) : bodyIn(q, s, 1.4, (rnd() - 0.5), (rnd() - 0.5));
        const lotR: Rect = pod ? q : body;
        lot(lotR, { tower: tower(rnd, body, { skin: rnd() < 0.5 ? 'glass' : 'office', fh: 3.8, podium: pod, height: h, antenna: rnd() < 0.15 ? 10 + rnd() * 10 : 0 }) });
        if (!pod && (W(q) - W(body) > 8 || H(q) - H(body) > 8)) lot(q, { use: 'yard' });   // 本体のまわりの空き: 広場 (地面だけ)
      } else if (u < 0.86) plaza(q);
      else lot(inset(q, 1), { use: 'parking' });
    });
  } else if (dist === 'shop') {
    const P = CITY_DISTRICT.PROMENADE;
    if (cz > P.z0 && cz < P.z1 && cx > P.x0 && cx < P.x1 && ok(R)) {
      // 歩行者天国 (C5): 区画の真ん中を東西に 抜ける 幅 14 m の通り。通りに面する店は すき間なく並べて 通りを囲む
      const w = P.w, zc = (R[1] + R[3]) / 2;
      for (const half of [[R[0], R[1], R[2], zc - w / 2], [R[0], zc + w / 2, R[2], R[3]]] as Rect[]) {
        const north = half[3] <= zc;
        const dP = 16 + rnd() * 4, dO = 20 + rnd() * 6;
        // 通りに面する店の並び (間口 8〜15 m、すき間なし、3〜6 階。アーケードの屋根 9 m より高い)
        const pz0 = north ? half[3] - dP : half[1], pz1 = north ? half[3] : half[1] + dP;
        let x = half[0];
        while (x < half[2] - 0.01) {
          let fw = 8 + rnd() * 7; if (half[2] - x - fw < 8) fw = half[2] - x;
          lot([x, pz0, x + fw, pz1], { kind: 'office', floors: 3 + Math.floor(rnd() * 4), shop: true });
          x += fw;
        }
        // 外の道路に面する並び (6〜11 階) と その間の 裏の駐車場
        const oz0 = north ? half[1] : half[3] - dO, oz1 = north ? half[1] + dO : half[3];
        let q = half[0];
        while (q < half[2] - 8) { const fw = Math.min(14 + rnd() * 20, half[2] - q); if (fw >= 8) lot([q, oz0, q + fw, oz1], { kind: 'office', floors: 6 + Math.floor(rnd() * 6), shop: true }); q += fw + rnd() * 1.5; }
        const mz0 = north ? oz1 + 3 : pz1 + 3, mz1 = north ? pz0 - 3 : oz0 - 3;
        if (mz1 - mz0 > 6) lot([half[0] + 2, mz0, half[2] - 2, mz1], { use: 'parking' });
      }
      lot([R[0], zc - w / 2, R[2], zc + w / 2], { use: 'path' });          // 通りの地面 (石畳の下)
      (ctx.layout.promenades ??= []).push({ name: P.name, x0: R[0], x1: R[2], z: zc, w, arcade: Math.abs(cx - P.arcadeX) < 60 });
      for (const l of out) ctx.lots.push(l);
      return true;
    }
    if (rnd() < 0.3 && ok(inset(R, 2))) {
      // 百貨店: 区画いっぱいの 7〜9 階
      const [a, b] = split(inset(R, 2), 0.78, 8);
      lot(a, { kind: 'office', floors: 7 + Math.floor(rnd() * 3), shop: true });
      plaza(b, false);
    } else {
      // 商業ビルの並び (外周)。内側は 駐車場か 中層
      const dep = 24 + rnd() * 10;
      const row = (x0: number, z0: number, x1: number, z1: number, alongX: boolean) => {
        let p = alongX ? x0 : z0; const e = alongX ? x1 : z1;
        while (p < e - 8) {
          const w = Math.min(14 + rnd() * 26, e - p);
          const r: Rect = alongX ? [p, z0, p + w, z1] : [x0, p, x1, p + w];
          if (w >= 8 && ok(r)) lot(r, { kind: 'office', floors: 5 + Math.floor(rnd() * 7), shop: true });
          p += w + rnd() * 1.2;
        }
      };
      row(R[0], R[1], R[2], R[1] + dep, true); row(R[0], R[3] - dep, R[2], R[3], true);
      row(R[0], R[1] + dep + 2, R[0] + dep, R[3] - dep - 2, false); row(R[2] - dep, R[1] + dep + 2, R[2], R[3] - dep - 2, false);
      const I: Rect = [R[0] + dep + 4, R[1] + dep + 4, R[2] - dep - 4, R[3] - dep - 4];
      if (W(I) > 12 && H(I) > 12) { if (rnd() < 0.5) lot(I, { use: 'parking' }); else lot(I, { kind: 'office', floors: 4 + Math.floor(rnd() * 4), shop: false }); }
    }
  } else {
    // 湾岸: タワーマンション (対角の 2 つの 4 分の 1)、板状マンション、公園
    const cells = quads(R, 12), diag = rnd() < 0.5 ? [0, 3] : [1, 2];
    cells.forEach((q, k) => {
      if (!ok(q)) return;
      if (diag.includes(k) && cells.length === 4 || (cells.length === 2 && k === 0)) {
        const s = clamp(Math.min(W(q), H(q)) - 14, 26, 38);
        const body = bodyIn(inset(q, 6), s, 1.05, 0, 0);
        const h = 95 + rnd() * 70;
        lot(q, { tower: tower(rnd, body, { skin: 'res', fh: 3.15, podium: 2, height: h, tiers: rnd() < 0.5 ? 1 : 2, chamfer: rnd() < 0.5 ? 4 : 0, taper: 0, antenna: 0 }) });
      } else if (rnd() < 0.6) {
        // 板状マンション: 奥行き 13 m の棟を 長い辺に沿って 1〜2 棟
        const longX = W(q) >= H(q), n = Math.min(W(q), H(q)) >= 13 * 2 + 12 ? 2 : 1;
        for (let k2 = 0; k2 < n; k2++) {
          const r: Rect = longX ? [q[0] + 1, k2 ? q[3] - 14 : q[1] + 1, q[2] - 1, k2 ? q[3] - 1 : q[1] + 14] : [k2 ? q[2] - 14 : q[0] + 1, q[1] + 1, k2 ? q[2] - 1 : q[0] + 14, q[3] - 1];
          lot(r, { kind: 'apartment', floors: 8 + Math.floor(rnd() * 7) });
        }
      } else plaza(q);
    });
  }
  for (const l of out) { if (l.tower) l.tower.district = dist; ctx.lots.push(l); }
  return out.length > 0;
}
