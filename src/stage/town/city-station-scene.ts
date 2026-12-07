/**
 * 瑞都駅 (C6) の描画: 高架の広い床 (外側の線の外 3.2 m まで)・床の柱・外側の線路 (バラスト・枕木・レール)・
 * 島式ホーム 2 面 (屋根・灯り・ベンチ・階段・エレベーター・駅名標)。
 * 座標は rail-side-scene と同じ (s = 線路の距離、lat = 横位置、高さは レールの頭から)。
 */
import * as THREE from 'three';
import type { Buf } from './buf';
import { BALLAST_TOP, railFrame, railNominalY } from './rail-profile';
import type { RailSide } from './rail-side';
import { SCALE } from '../scale';
import { CSTATION, PIER, RAIL_HW, deckHalf, outerLat } from '../city/rail';

const c = (h: number) => new THREE.Color(h);
const CONC = c(0xb3b1aa), CONC2 = c(0x8f8e88), DECK = c(0x9d9b94), YEL = c(0xe0b422), STEEL = c(0x6d7176), STEEL2 = c(0x555a5f);
const ROOF = c(0xd3d6da), FASCIA = c(0x1f5fa8), WOOD = c(0x6b4d33), LAMPC = c(0xfff0c8), BAL = c(0x8a8378), SLP = c(0x9b968c), RAILC = c(0x6e6a66), DARK = c(0x3a3c40);

export interface StationBufs { std: Buf; glass: Buf; lamp: Buf; sign: Buf }
type BX = (b: Buf, s0: number, s1: number, lat0: number, lat1: number, y0: number, y1: number, col: THREE.Color) => void;
type FF = (s: number, lat: number, dy: number) => [number, number, number];

export function buildCityStation(side: RailSide, F: FF, bx: BX, B: StationBufs, ground: (x: number, z: number) => number) {
  const R = side.rail, S = side.stationS, C = CSTATION, RL = SCALE.rail;
  const H0 = BALLAST_TOP + 0.04 + RL.railHeight;          // 床 (道路の面) から レールの頭まで
  const { std, glass, lamp, sign } = B;
  const span = C.turnOut + 12, ds = 2;

  // ---- 高架の広い床: 上面 (本線の高架の外 ±5.1 m から)・下面・側面・高欄 ----
  for (let d = -span; d < span; d += ds) {
    const s0 = S + d, s1 = s0 + ds, w0 = deckHalf(d), w1 = deckHalf(d + ds);
    if (w0 < 5.15 && w1 < 5.15) continue;
    for (const sd of [-1, 1]) {
      const q = (s: number, lat: number, dy: number) => F(s, sd * lat, dy);
      const quad = (a: number[], b2: number[], c2: number[], d2: number[], col: THREE.Color) => sd > 0 ? std.quad(a, b2, c2, d2, col) : std.quad(b2, a, d2, c2, col);
      quad(q(s0, 5.1, -H0 + 0.06), q(s0, w0, -H0 + 0.06), q(s1, w1, -H0 + 0.06), q(s1, 5.1, -H0 + 0.06), DECK);
      quad(q(s0, w0, -H0 - 1.25), q(s0, 0, -H0 - 1.25), q(s1, 0, -H0 - 1.25), q(s1, w1, -H0 - 1.25), CONC2);
      // 高欄 (駅ビルへの連絡通路の口は 開ける)
      const top = sd > 0 && s1 > S - C.bridgeW / 2 + 0.01 && s0 < S + C.bridgeW / 2 - 0.01 ? -H0 + 0.06 : -H0 + 1.1;
      quad(q(s0, w0, -H0 - 1.25), q(s1, w1, -H0 - 1.25), q(s1, w1, top), q(s0, w0, top), CONC);
      if (top > 0) {
        quad(q(s0, w0 - 0.2, top), q(s0, w0, top), q(s1, w1, top), q(s1, w1 - 0.2, top), CONC);
        quad(q(s1, w1 - 0.2, -H0 + 0.06), q(s1, w1 - 0.2, top), q(s0, w0 - 0.2, top), q(s0, w0 - 0.2, -H0 + 0.06), CONC);
      }
    }
  }
  // 柱 (中央分離帯に 1 本) と 上の横梁 (床の幅いっぱい)。本線の高架の柱も ここで描く (roadside の柱の代わり)
  for (const p of side.piers ?? []) {
    const d = p.s - S, near = Math.abs(d) < C.turnOut + 20, hl = near ? PIER.stationHl : PIER.hl, hw = near ? PIER.stationHw : PIER.hw;
    const f = railFrame(R, p.s), x = f.x - f.tz * p.lat, z = f.z + f.tx * p.lat, base = railNominalY(R, p.s);
    const w = Math.max(deckHalf(d), RAIL_HW + 0.8) - 0.3, capH = near ? 1.6 : 1.1;
    bx(std, p.s - hl, p.s + hl, p.lat - hw, p.lat + hw, ground(x, z) - base - 1.5, -H0 - 1.25 - capH, CONC2);
    // 横梁: 中央は厚く、端へ 細く (二段)
    bx(std, p.s - hl * 0.9, p.s + hl * 0.9, -w * 0.55, w * 0.55, -H0 - 1.25 - capH, -H0 - 1.25, CONC2);
    bx(std, p.s - hl * 0.9, p.s + hl * 0.9, -w, w, -H0 - 1.25 - capH * 0.55, -H0 - 1.25, CONC2);
  }
  // 駅ビルへの 連絡通路 (南の床の縁から 駅ビルの北の面まで、屋根と ガラスの壁)
  {
    const s0 = S - C.bridgeW / 2, s1 = S + C.bridgeW / 2, l0 = deckHalf(0) - 0.2, l1 = C.bldg.lat0 + 0.05;
    bx(std, s0, s1, l0, l1, -H0 - 0.6, -H0 + 0.1, CONC2);
    bx(std, s0 - 0.2, s1 + 0.2, l0, l1, -H0 + 3.4, -H0 + 3.7, ROOF);
    for (const e of [s0, s1 - 0.08]) bx(glass, e, e + 0.08, l0, l1, -H0 + 0.1, -H0 + 3.4, c(0xffffff));
  }

  // ---- 外側の線路 (分かれ目から ホームの外側へ) ----
  for (let d = -C.turnOut; d < C.turnOut; d += ds) {
    const s0 = S + d, s1 = s0 + ds, l0 = outerLat(d), l1 = outerLat(d + ds);
    if (l0 - RL.trackSpacing / 2 < 0.02 && l1 - RL.trackSpacing / 2 < 0.02) continue;
    for (const sd of [-1, 1]) {
      const L0 = sd * l0, L1 = sd * l1, qd = (a: number[], b2: number[], c2: number[], d2: number[], b: Buf, col: THREE.Color) => sd > 0 ? b.quad(a, b2, c2, d2, col) : b.quad(b2, a, d2, c2, col);
      // バラスト (本線のバラストから離れた所だけ)
      if (Math.min(l0, l1) > 4.5) qd(F(s0, L0 - sd * 1.5, -H0 + 0.07), F(s0, L0 + sd * 1.5, -H0 + 0.07), F(s1, L1 + sd * 1.5, -H0 + 0.07), F(s1, L1 - sd * 1.5, -H0 + 0.07), std, BAL);
      // 枕木 (本線と重なる所は 置かない)
      if (Math.min(l0, l1) > 3.2) for (let sl = Math.ceil(s0 / RL.sleeperSpacing) * RL.sleeperSpacing; sl < s1; sl += RL.sleeperSpacing) {
        const l = sd * outerLat(sl - S);
        bx(std, sl - 0.1, sl + 0.1, l - 1.0, l + 1.0, -RL.railHeight - 0.05, -RL.railHeight, SLP);
      }
      // レール
      for (const g of [-RL.gauge / 2, RL.gauge / 2]) for (const e of [-0.035, 0.035]) {
        qd(F(s0, L0 + g + e, -RL.railHeight), F(s0, L0 + g + e, 0), F(s1, L1 + g + e, 0), F(s1, L1 + g + e, -RL.railHeight), std, RAILC);
        if (e > 0) qd(F(s0, L0 + g - 0.035, 0), F(s0, L0 + g + 0.035, 0), F(s1, L1 + g + 0.035, 0), F(s1, L1 + g - 0.035, 0), std, RAILC);
      }
    }
  }

  // ---- 島式ホーム ----
  const hl = C.platLen / 2, c0 = S - hl + 6, c1 = S + hl - 6;
  for (const p of side.platforms) {
    const sd = Math.sign(p.lat0), a = Math.min(p.lat0, p.lat1), b = Math.max(p.lat0, p.lat1), mid = (a + b) / 2;
    bx(std, p.s0, p.s1, a, b, -H0, C.platH, CONC);
    for (const e of [a, b]) {
      const inn = e === a ? 1 : -1;     // ホームの内へ
      bx(std, p.s0, p.s1, Math.min(e, e + inn * 0.7), Math.max(e, e + inn * 0.7), C.platH, C.platH + 0.012, YEL);
      bx(std, p.s0, p.s1, Math.min(e, e + inn * 0.1), Math.max(e, e + inn * 0.1), C.platH + 0.012, C.platH + 0.014, c(0xf2f2ee));
    }
    // 屋根 (中央の柱 1 列)
    bx(std, c0, c1, a + 0.4, b - 0.4, 4.6, 4.8, ROOF);
    for (const e of [a + 0.4, b - 0.5]) bx(std, c0, c1, e, e + 0.1, 4.52, 4.86, FASCIA);
    for (let s = c0 + 4; s <= c1 - 3; s += 10) {
      bx(std, s - 0.12, s + 0.12, mid - 0.12, mid + 0.12, C.platH, 4.6, STEEL);
      for (const l of [a + 2.2, b - 2.2]) bx(lamp, s - 0.8, s + 0.8, l - 0.1, l + 0.1, 4.5, 4.58, LAMPC);
    }
    // 階段 (コンコースへ下りる): 囲いのガラスと 下りる段
    const st0 = S - 22, st1 = S - 4, sw = 1.5;
    for (const e of [-sw, sw]) bx(glass, st0, st1, mid + e - 0.04, mid + e + 0.04, C.platH, C.platH + 1.1, c(0xffffff));
    bx(glass, st1 - 0.08, st1, mid - sw, mid + sw, C.platH, C.platH + 1.1, c(0xffffff));
    bx(std, st0, st1, mid - sw + 0.05, mid + sw - 0.05, C.platH, C.platH + 0.003, DARK);    // 階段の口 (上から見た暗がり)
    // エレベーター
    bx(glass, S + 14, S + 17, mid - 1.3, mid + 1.3, C.platH, C.platH + 3.0, c(0xffffff));
    bx(std, S + 13.9, S + 17.1, mid - 1.4, mid + 1.4, C.platH + 3.0, C.platH + 3.25, STEEL2);
    // ベンチ (屋根の柱の両側)
    for (const s of [S - 36, S + 6, S + 30]) for (const l of [mid - 1.6, mid + 1.6]) {
      bx(std, s - 0.9, s + 0.9, l - 0.22, l + 0.22, C.platH + 0.4, C.platH + 0.46, WOOD);
      for (const e of [-0.8, 0.8]) bx(std, s + e - 0.04, s + e + 0.04, l - 0.2, l + 0.2, C.platH, C.platH + 0.4, STEEL2);
    }
    // 駅名標 (線路に直角、屋根から吊る)
    for (const s of [S - 40, S + 24, S + 42]) {
      for (const l of [a + 1.6, b - 1.6]) {
        bx(std, s - 0.04, s + 0.04, l - 0.04, l + 0.04, C.platH + 2.9, 4.6, STEEL);
        sign.quad(F(s, l - 1.0, C.platH + 2.1), F(s, l + 1.0, C.platH + 2.1), F(s, l + 1.0, C.platH + 2.9), F(s, l - 1.0, C.platH + 2.9), null, [0, 0, 1, 0, 1, 1, 0, 1]);
      }
    }
    void sd;
  }
}
