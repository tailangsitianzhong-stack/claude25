/**
 * 超高層ビル (C4) の形。敷地 (台座の外形) と 本体の段・冠・アンテナの指定から、
 * 描画 (townscape.ts) と 高さ・検査 (blocks.ts・stage-check) が使う 立体の部品の並びを作る。
 * THREE を使わない (検査からも呼ぶ)。
 *
 *        ┃  アンテナ (赤い灯)
 *       ▟█▙ 冠 (段・尖塔・斜め・灯籠)
 *       ███  最上段 (先細り)
 *      █████ 中段 (後退)
 *     ███████ 下段
 *   ▀▀▀▀▀▀▀▀▀▀▀ 台座 (店の入った低層。1 階は店舗)
 */

/** 外装: glass = ガラスのカーテンウォール, office = 窓の並ぶオフィス, res = タワーマンション (バルコニー) */
export type TowerSkin = 'glass' | 'office' | 'res';
export type CrownKind = 'flat' | 'stepped' | 'spire' | 'slant' | 'lantern';

export interface TowerSpec {
  skin: TowerSkin;
  /** 台座の階数 (0 = なし。台座は 敷地いっぱい) */
  podium: number;
  /** 本体の外形 (敷地の中の長方形) */
  body: [number, number, number, number];
  /** 本体の段: 下から [階数, 一つ下の段からの後退 m] */
  tiers: [number, number][];
  /** 角を落とした八角形 (落とす長さ m、0 = 四角) */
  chamfer: number;
  /** 最上段の 上端での 内側への寄り (先細り m) */
  taper: number;
  crown: CrownKind;
  /** アンテナの長さ (0 = なし) */
  antenna: number;
  /** 本体の階高 */
  fh: number;
  /** 地区の名前 (検査・地図用) */
  district?: string;
  /** 1 階の床の高さ (敷地の地面の中央値)。furnish が入れる */
  ground?: number;
  /** 敷地の中で いちばん低い地面 (外壁と基壇は ここまで下りる)。furnish が入れる */
  foot?: number;
}

/** 台座の階高 (1 階は店舗) */
export const PODIUM_FH = 4.5;

export type PartSkin = TowerSkin | 'shop' | 'roof' | 'plain' | 'lit' | 'red';
/**
 * 立体の部品: 長方形 (角を落とせる) の柱体。上端は 先細り (taper)・斜め (slant: 軸 0 = x の +側が dy 高い)・
 * 四角錐 (apex: 頂点の高さ) にできる。walls = 側面の外装、cap = 上面の色の種類
 */
export interface TPart {
  x0: number; z0: number; x1: number; z1: number; y0: number; y1: number;
  walls: PartSkin; cap: PartSkin; chamfer: number; taper: number;
  slant?: { axis: 0 | 1; dy: number };
  apex?: number;
  /** 窓の割り付けの基準の高さ (階の帯をそろえる) */
  base: number; fh: number;
}

/** 段・冠・アンテナを 立体の部品へ */
export function towerParts(t: TowerSpec, lot: { x0: number; z0: number; x1: number; z1: number }): TPart[] {
  const g = t.ground ?? 0, f = Math.min(g, t.foot ?? g), out: TPart[] = [];
  let y = g;
  if (t.podium > 0) {
    const yt = g + t.podium * PODIUM_FH;
    out.push({ ...lot, y0: f - 0.3, y1: yt, walls: 'shop', cap: 'roof', chamfer: 0, taper: 0, base: g, fh: PODIUM_FH });
    y = yt;
  }
  let [x0, z0, x1, z1] = t.body;
  const base = y;
  t.tiers.forEach(([floors, inset], k) => {
    x0 += inset; z0 += inset; x1 -= inset; z1 -= inset;
    const top = k === t.tiers.length - 1, y1 = y + floors * t.fh;
    const ch = Math.min(t.chamfer, (Math.min(x1 - x0, z1 - z0)) * 0.3);
    out.push({ x0, z0, x1, z1, y0: k === 0 && t.podium === 0 ? f - 0.3 : y, y1, walls: t.skin, cap: 'roof', chamfer: ch, taper: top ? t.taper : 0, base, fh: t.fh });
    y = y1;
  });
  // 冠: 最上段の上端の形 (先細りの後)
  const last = out[out.length - 1], tp = last.taper;
  const cx0 = x0 + tp, cz0 = z0 + tp, cx1 = x1 - tp, cz1 = z1 - tp, w = cx1 - cx0, d = cz1 - cz0, m = Math.min(w, d);
  const ch = last.chamfer * (m / Math.max(1, Math.min(x1 - x0, z1 - z0)));
  const box = (ix: number, h: number, walls: PartSkin, cap: PartSkin, extra: Partial<TPart> = {}) => {
    const p: TPart = { x0: cx0 + ix, z0: cz0 + ix, x1: cx1 - ix, z1: cz1 - ix, y0: y, y1: y + h, walls, cap, chamfer: Math.max(0, ch - ix * 0.4), taper: 0, base: y, fh: t.fh, ...extra };
    out.push(p); y += h; return p;
  };
  switch (t.crown) {
    case 'flat':      // 屋上の設備 (目隠しの壁) とヘリポートの台
      box(m * 0.18, 4.5, 'plain', 'roof');
      break;
    case 'stepped':   // 段々の冠 (ガラス)
      box(m * 0.12, t.fh * 2, t.skin, 'roof'); box(m * 0.24, t.fh * 2, t.skin, 'roof'); box(m * 0.34, t.fh * 1.5, 'plain', 'roof');
      break;
    case 'spire':     // 四角錐の屋根 (尖塔の根もと)
      box(m * 0.08, 3, 'lit', 'plain', { apex: Math.max(12, m * 0.7) });
      y += Math.max(12, m * 0.7);
      break;
    case 'slant': {   // 斜めに切った頂部 (片側が高い)
      const dy = Math.max(10, m * 0.45);
      box(0, 3, t.skin, t.skin, { slant: { axis: w >= d ? 0 : 1, dy } });
      y += dy;
      break;
    }
    case 'lantern':   // 灯籠のような 光る頂部
      box(m * 0.1, 6, 'lit', 'roof'); box(m * 0.2, 3, 'plain', 'roof');
      break;
  }
  if (t.antenna > 0) {
    const cx = (cx0 + cx1) / 2, cz = (cz0 + cz1) / 2, r = 0.5;
    const ya = t.crown === 'spire' ? y - 2 : y;
    out.push({ x0: cx - r, z0: cz - r, x1: cx + r, z1: cz + r, y0: ya, y1: ya + t.antenna, walls: 'plain', cap: 'plain', chamfer: 0, taper: 0, base: ya, fh: 3 });
    out.push({ x0: cx - 0.8, z0: cz - 0.8, x1: cx + 0.8, z1: cz + 0.8, y0: ya + t.antenna, y1: ya + t.antenna + 1.2, walls: 'red', cap: 'red', chamfer: 0, taper: 0, base: ya, fh: 3 });
  }
  return out;
}

/** 屋上 (冠の上・アンテナを除く) の高さ */
export function towerTop(parts: TPart[]) {
  let y = -Infinity;
  for (const p of parts) if (p.walls !== 'red' && !(p.x1 - p.x0 < 2)) y = Math.max(y, p.y1 + (p.slant?.dy ?? 0) + (p.apex ?? 0));
  return y;
}
