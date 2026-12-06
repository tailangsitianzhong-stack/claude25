/**
 * 線路の高さ (three.js 非依存): 踏切の上ではレールの頭が板と同じ高さ (路面 + 7 cm)、
 * 踏切の両側 TAPER m でバラストの上のレール (路面 + 0.12 + 0.04 + 0.16) へなだらかに上がる。
 * 電車の車輪の高さと、線路の描画 (scene.ts) が同じ式を使う。
 */
import { SCALE } from '../scale';
import type { Road } from '../roads';

export const TAPER = 3;
export const BALLAST_TOP = 0.12;

/** 踏切 cross ([s0,s1] の並び) からの距離で 0 (踏切の上) 〜 1 (バラストの上) */
export function railLevel(cross: [number, number][], s: number) {
  let d = Infinity;
  for (const [a, b] of cross) d = Math.min(d, s < a ? a - s : s > b ? s - b : 0);
  const t = Math.max(0, Math.min(1, d / TAPER));
  return t;
}

/** s の所のレールの頭の高さ [m、絶対] */
export function railHeadY(r: Road, cross: [number, number][], s: number) {
  let i = 0, lo = 0, hi = r.n - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (r.s[m] <= s) lo = m; else hi = m; }
  i = lo;
  const u = Math.max(0, Math.min(1, (s - r.s[i]) / ((r.s[i + 1] - r.s[i]) || 1)));
  const f = railLevel(cross, s);
  return r.surfaceH(i, u, 0) + r.rank * 0.004 + 0.07 + f * (BALLAST_TOP + 0.04 + SCALE.rail.railHeight - 0.07);
}
