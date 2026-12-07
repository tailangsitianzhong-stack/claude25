/**
 * 信号の周期 (街と交通で共通)。60 秒: 東西 青25 黄3 赤32 / 南北 赤30 青25 黄3 赤2 (全赤 2 秒ずつ)。
 * axis 0 = 東西に走る車 (z 一定の道路)、1 = 南北に走る車
 */
export const SIGNAL_CYCLE = 60;
/**
 * 0 = 青, 1 = 黄, 2 = 赤。plan 1 = 南北が主の交差点 (IC 取付道路 × 田舎道): 東西 青12 黄3 赤45 / 南北 赤17 青38 黄3 赤2
 * plan 2 = スクランブル (瑞都): 東西 青20 黄3 / 南北 青20 黄3 / 最後の 12 秒は 車がすべて赤 (歩行者が斜めにも渡る)
 */
export function signalPhase(axis: number, tSec: number, plan = 0): 0 | 1 | 2 {
  const t = ((tSec % SIGNAL_CYCLE) + SIGNAL_CYCLE) % SIGNAL_CYCLE;
  if (plan === 2) return axis === 0 ? (t < 20 ? 0 : t < 23 ? 1 : 2) : (t < 25 ? 2 : t < 45 ? 0 : t < 48 ? 1 : 2);
  const g = plan === 1 ? 12 : 25;
  return axis === 0 ? (t < g ? 0 : t < g + 3 ? 1 : 2) : (t < g + 5 ? 2 : t < 55 ? 0 : t < 58 ? 1 : 2);
}
