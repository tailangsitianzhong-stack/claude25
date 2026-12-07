/**
 * 用水路の形 (描画と走る地面で共通)。three.js に依存しない。
 *  - どの点を描くか (道路の下の暗渠・分かれ目と合流の水の中・溜池の中は 描かない)
 *  - 断面: 底 (半幅 b) → コンクリートの斜面 → 縁 (半幅 t) → 管理道 (幅 apron) → 草の土手 (外へ BANK_W で BANK_H 下がる)
 *  - 地面の高さ: 地形の 4 m 格子では 幅 5 m の溝を表せないので、用水路のまわりだけは この断面の高さで走る
 */
import { WATER_SPEC, channelSurface, isChannel, pondRho, type Terrain } from '../terrain';
import { distToLine, segProject } from '../geom';
import type { TownLayout, Waterway } from './layout';

/** 土手: 管理道の外へ BANK_W [m] で BANK_H [m] 下がる */
export const BANK_W = 3.2, BANK_H = 1.7;

/** 用水路 n の 点ごとの「描く」 */
export function channelActive(L: TownLayout, T: Terrain, n: number) {
  const ww = L.waterways[n], R = ww.pts, line = T.water[n];
  const byId = (id: string) => L.waterways.find((w) => w.id === id) ?? null;
  const from = ww.from ? byId(ww.from.id) : null, into = ww.into ? byId(ww.into.id) : null;
  // 川からは 岸の外 (水門) から。用水路へは 相手の縁 (斜面の上端) まで描いて 合流口につなぐ
  const reach = (w: Waterway | null) => !w ? 0 : isChannel(w.kind) ? WATER_SPEC[w.kind].t - 0.05 : WATER_SPEC[w.kind].kindR + 1.5;
  const inPond = (p: [number, number]) => L.ponds.some((q) => pondRho(q, p[0], p[1]) < 1.04);
  return R.map((p, i) => !line.under[i] && !inPond(p)
    && !(from && i < R.length / 2 && distToLine(from.pts, p[0], p[1]) < reach(from))
    && !(into && i > R.length / 2 && distToLine(into.pts, p[0], p[1]) < reach(into)));
}
export const inAnyPond = (L: TownLayout, x: number, z: number) => L.ponds.some((q) => pondRho(q, x, z) < 1.04);

interface Seg { n: number; s: number }
const CELL = 32;

/** 用水路のまわりの 走る地面 (コンクリート・管理道・土手) */
export class ChannelGround {
  private grid = new Map<number, Seg[]>();
  private act: boolean[][] = [];
  private reach = 0;

  constructor(readonly L: TownLayout, readonly T: Terrain) {
    L.waterways.forEach((w, n) => {
      this.act[n] = [];
      if (!isChannel(w.kind)) return;
      const sp = WATER_SPEC[w.kind], R = w.pts, act = channelActive(L, T, n), r = sp.t + sp.apron + BANK_W;
      this.act[n] = act;
      this.reach = Math.max(this.reach, r);
      for (let s = 0; s < R.length - 1; s++) {
        if (!act[s] || !act[s + 1]) continue;
        const x0 = Math.min(R[s][0], R[s + 1][0]) - r, x1 = Math.max(R[s][0], R[s + 1][0]) + r;
        const z0 = Math.min(R[s][1], R[s + 1][1]) - r, z1 = Math.max(R[s][1], R[s + 1][1]) + r;
        for (let j = Math.floor(z0 / CELL); j <= Math.floor(z1 / CELL); j++) for (let i = Math.floor(x0 / CELL); i <= Math.floor(x1 / CELL); i++) {
          const key = (j + 1000) * 4096 + (i + 2000);
          let a = this.grid.get(key); if (!a) { a = []; this.grid.set(key, a); }
          a.push({ n, s });
        }
      }
    });
  }

  /** (x, z) の 用水路の面の高さ。範囲の外は null。wet: 水の中 */
  height(x: number, z: number, out?: { wet: boolean }) {
    const a = this.grid.get((Math.floor(z / CELL) + 1000) * 4096 + (Math.floor(x / CELL) + 2000));
    if (!a) return null;
    let best: number | null = null, bd = Infinity, wet = false;
    for (const { n, s } of a) {
      const w = this.L.waterways[n], sp = WATER_SPEC[w.kind], R = w.pts, ln = this.T.water[n];
      const pr = segProject(x, z, R[s][0], R[s][1], R[s + 1][0], R[s + 1][1]);
      if (pr.d >= bd || pr.d > sp.t + sp.apron + BANK_W) continue;
      // 区間の外へ はみ出す所 (端の点の先) は その区間で扱わない (となりの区間か 地形)
      if ((pr.t <= 0 && (s === 0 || !this.act[n][s - 1])) || (pr.t >= 1 && (s + 1 === R.length - 1 || !this.act[n][s + 2]))) continue;
      const crest = ln.crest[s] + (ln.crest[s + 1] - ln.crest[s]) * Math.min(1, Math.max(0, pr.t));
      const lvl = ln.levels[s], d = pr.d;
      let y: number;
      if (d <= sp.t) y = channelSurface(sp, lvl, crest, d);
      else if (d <= sp.t + sp.apron) y = crest;
      else y = crest - BANK_H * (d - sp.t - sp.apron) / BANK_W;
      bd = d; best = y;
      wet = d < sp.b + (sp.t - sp.b) * Math.min(1, sp.depth / Math.max(0.01, crest - (lvl - sp.depth)));
    }
    if (out) out.wet = wet;
    return best;
  }
}
