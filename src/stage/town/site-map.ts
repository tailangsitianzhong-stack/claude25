/**
 * 地面の分類 (E1): 地点 (x, z) に 何があるかを 1 か所で答える。
 *
 *   車道・歩道・路肩・線路と柵の内・川や用水路の水面・溜池・海・砂浜・建物の敷地・段 (D4)・建物・平らな場所 (PA・駐車場・岸壁)・
 *   トンネルの上・坑口・擁壁・高架の下・地図の外
 *
 * 置くもの (柵・街灯・電柱・信号・横断歩道・標識・デリニエーター・ミラー・木・農家の部品・ボラード) は
 * 自分で「避ける所」の一覧を持たず、PLACE の 1 行 (置いてよい所) と site.ok() で決める。
 * 新しい地面の種類を足したら、PLACE の allow に書いていない物は すべて そこを避ける (書き忘れても 置かない側に倒れる)。
 *
 * THREE を使わない (配置・検査から使う)。
 */
import type { Road, RoadNetwork } from '../roads';
import { LEVEL_SEP } from '../roads';
import { Ground, WATER_SPEC, isChannel, pondRho, type Terrain } from '../terrain';
import { segProject } from '../geom';
import { SCALE } from '../scale';
import type { TownLayout, Lot } from './layout';
import { padContains, polyEdgeDist, type Sites } from './sites';
import { BANK_W, channelActive } from './water';

/** 地面の種類 (ビット)。1 地点に いくつも重なる (歩道 + 橋の上、車道 + 高架の下 など) */
export const enum Site {
  /** 車道 (舗装)。線路は RAIL */
  Road = 1 << 0,
  /** 歩道 (縁石の上) */
  Sidewalk = 1 << 1,
  /** 歩道のない道路の 舗装端の外 1 m (路肩の帯) */
  Shoulder = 1 << 2,
  /** 線路の道床 */
  Rail = 1 << 3,
  /** 線路の柵の内側 (道床の外 〜 中心線から 柵の線まで) */
  RailSide = 1 << 4,
  /** 川・小川・用水路の水面 (橋・暗渠の上は 含まない) */
  Water = 1 << 5,
  /** 溜池 */
  Pond = 1 << 6,
  /** 海 */
  Sea = 1 << 7,
  /** 砂浜 */
  Beach = 1 << 8,
  /** 建物の敷地 (路地・駐車場・校庭は Yard) */
  Lot = 1 << 9,
  Yard = 1 << 10,
  /** 敷地の段 (D4) の上 */
  Terrace = 1 << 11,
  /** 建物 (外形の中) */
  Building = 1 << 12,
  /** 平らな場所 (PA・SA・駐車場・コンテナヤード・岸壁・防波堤・モール) */
  Pad = 1 << 13,
  /** トンネルの上 (山・土かぶり) */
  TunnelTop = 1 << 14,
  /** トンネルの坑口のまわり */
  Portal = 1 << 15,
  /** 擁壁 (壁の線から 0.6 m) */
  Retaining = 1 << 16,
  /** 高架・跨線橋の下 (高さ y を渡した時だけ) */
  UnderDeck = 1 << 17,
  /** 橋・高架の上 (道路の面が 下の地面・水を覆う) */
  Deck = 1 << 18,
  /** 地図の外 (地形の端 8 m を含む) */
  Outside = 1 << 19,
  /** 街の区画の地面 (地形の種類 Lot: 建物と建物の間・庭) */
  Block = 1 << 20,
  /** 道路わきの地面 (地形の種類 Verge: 法面の小段・舗装の下) */
  Bank = 1 << 21,
  /** 急な斜面 (地形の種類 Rock) */
  Cliff = 1 << 22,
  /** 川の土手 (水面の外 〜 堤の肩)・用水路の縁と管理道・土手 (橋・暗渠の上は 含まない) */
  Levee = 1 << 23,
}
/** すべての種類 (新しい種類を足したら ここも広げる) */
export const SITE_ALL = (1 << 24) - 1;

export const SITE_NAMES: [Site, string][] = [
  [Site.Road, '車道'], [Site.Sidewalk, '歩道'], [Site.Shoulder, '路肩'], [Site.Rail, '線路'], [Site.RailSide, '線路の柵の内'],
  [Site.Water, '川・水路'], [Site.Pond, '溜池'], [Site.Sea, '海'], [Site.Beach, '砂浜'], [Site.Lot, '敷地'], [Site.Yard, '路地・駐車場・校庭'],
  [Site.Terrace, '段'], [Site.Building, '建物'], [Site.Pad, '平らな場所'], [Site.TunnelTop, 'トンネルの上'], [Site.Portal, '坑口'],
  [Site.Retaining, '擁壁'], [Site.UnderDeck, '高架の下'], [Site.Deck, '橋・高架の上'], [Site.Outside, '地図の外'],
  [Site.Block, '街の区画'], [Site.Bank, '道路わき'], [Site.Cliff, '急な斜面'], [Site.Levee, '土手・管理道'],
];
export const siteNames = (m: number) => [...SITE_NAMES.filter(([b]) => m & b).map(([, n]) => n), ...(m & SITE_MISSING ? ['要る地面がない'] : [])].join('・');

/** 坑口のまわりの半径 [m] */
export const PORTAL_R = 14;

export interface SiteQuery {
  /** この半径の中に かかる物も 数える (離れ) */
  rad?: number;
  /** ほかの道路の 車道・線路の道床からは rad に さらに これだけ離す (交わる道路の口をあける。歩道・路肩・柵の内は rad だけ) */
  roadRad?: number;
  /** この道路 (自分の道路) の 車道・歩道・路肩・線路・柵の内は 数えない (下の水を覆うのには 数える) */
  own?: Road;
  /** この種類だけ調べる (速さのため。ほかの種類も 返ることがある) */
  want?: number;
  /** 地点の高さ (根もと)。これと 3.5 m 以上ちがう高さの道路は 別の階 (上なら 高架の下) */
  y?: number;
}

/** 置くものの決まり: allow 以外の種類から rad (道路は rad + roadRad) 離す。far: この種類からは もっと離す。need: 根もとに この種類の どれかが 要る */
export interface PlaceRule { allow: number; rad: number; roadRad?: number; far?: [mask: number, rad: number][]; need?: number }
/** bad() の答えで「要る地面 (need) がない」 */
export const SITE_MISSING = 1 << 30;
/** 道路・線路の種類 (自分の道路は own で除く) */
const ROADS = Site.Road | Site.Sidewalk | Site.Shoulder | Site.Rail | Site.RailSide;
/** ふつうの地面 (草地 (印なし)・急な斜面・街の区画・道路わき) */
const LAND = Site.Block | Site.Bank | Site.Cliff;

/**
 * 置くものごとの「置いてよい所」。ここに書いていない種類は 避ける (新しい種類は 書き足すまで どれも避ける)。
 * own を渡す物は 自分の道路の上に立つ (自分の道路の 車道・歩道・路肩は 数えない)
 */
export const PLACE = {
  /** 線路の柵の柱 (own = 線路)。踏切の道路・高架の下・川・敷地・段には 立てない */
  railFence: { allow: LAND | Site.TunnelTop, rad: 0.3, roadRad: 2.2 },
  /** 街灯 (自分の道路の歩道)。橋の上は 可 */
  lamp: { allow: LAND | Site.Beach | Site.Deck | Site.Yard | Site.Levee, rad: 0.3, roadRad: 1.7 },
  /** 電柱 (自分の道路の 舗装端のすぐ外)。敷地との すき間が せまい */
  pole: { allow: LAND | Site.Beach | Site.Deck | Site.Yard | Site.Levee, rad: 0.1, roadRad: 1.4 },
  /** 信号の柱 (自分の道路の歩道。交わる道路の 歩道の角にも かかる) */
  signal: { allow: LAND | Site.Beach | Site.Sidewalk | Site.Shoulder | Site.Deck | Site.Yard | Site.UnderDeck | Site.Levee, rad: 0 },
  /** 横断歩道・停止線: 車道の上だけ (草地・歩道には 塗らない) */
  paint: { allow: LAND | Site.Road | Site.Deck | Site.UnderDeck | Site.Levee, rad: 0, need: Site.Road },
  /** 道路わきの標識・デリニエーター・矢羽根・カーブミラー (自分の道路の 路肩の外)。PA の中は 高速の標識だけ */
  roadside: { allow: LAND | Site.Beach | Site.Deck | Site.TunnelTop | Site.Retaining | Site.Levee, rad: 0.2, roadRad: 1.3 },
  /** 高速道路の標識 (PA の縁にも立つ) */
  roadsideExp: { allow: LAND | Site.Beach | Site.Deck | Site.TunnelTop | Site.Retaining | Site.Pad | Site.Levee, rad: 0.2, roadRad: 1.3 },
  /** 木 (道路からの離れは 見通しで 木の側が決める)。草地・岩だけ */
  tree: { allow: ROADS | Site.TunnelTop | Site.UnderDeck | Site.Deck | Site.Levee, rad: 0, far: [[Site.Sea | Site.Beach | Site.Block | Site.Lot | Site.Yard | Site.Terrace | Site.Building | Site.Pad | Site.Retaining, 8], [Site.Water | Site.Pond, 12], [Site.Portal, 16]] },
  /** 林 (中洲・社の森) の木: 川には 4 m まで寄せる */
  treeGrove: { allow: ROADS | Site.TunnelTop | Site.UnderDeck | Site.Deck | Site.Levee, rad: 0, far: [[Site.Sea | Site.Beach | Site.Block | Site.Lot | Site.Yard | Site.Terrace | Site.Building | Site.Pad | Site.Retaining, 8], [Site.Water | Site.Pond, 4], [Site.Portal, 16]] },
  /** 農家の部品 (屋敷・ハウス・かかし・ポンプ小屋)。草地だけ。水・土手と 道路 (車道・線路) からの離れは 部品ごと (farRad で渡す) */
  farm: { allow: 0, rad: 0, far: [[Site.Water | Site.Pond | Site.Levee, 0], [Site.Road | Site.Rail, 0]] },
  /** ボラード (遊歩道の入口: 歩道と 遊歩道の舗装の上) */
  bollard: { allow: LAND | Site.Sidewalk | Site.Road | Site.Lot | Site.Yard | Site.Pad | Site.Building, rad: 0 },
} satisfies Record<string, PlaceRule>;
export type PlaceKind = keyof typeof PLACE;

interface WSeg { ax: number; az: number; bx: number; bz: number; w: number; bank: number }
const CELL = 32;

export class SiteMap {
  private water = new Map<number, WSeg[]>();
  private rwall = new Map<number, WSeg[]>();
  private lots = new Map<number, Lot[]>();
  private blds = new Map<number, { x0: number; z0: number; x1: number; z1: number; terrace: boolean }[]>();
  private portals: { x: number; z: number }[] = [];
  readonly x0: number; readonly z0: number; readonly x1: number; readonly z1: number;
  /** 問い合わせの回数 (計測用。道路ごとの いちばん近い距離の 印にも使う) */
  queries = 0;
  /** 道路ごとの いちばん近い区間の距離 (bestQ = それを書いた問い合わせの番号) */
  private bestD: Float64Array; private bestQ: Int32Array;
  /** 道路の分類が届く 中心線からの距離の最大 (これより遠い区間は 見なくてよい) */
  private reach: number;
  private touched: Road[] = [];

  constructor(readonly net: RoadNetwork, readonly terrain: Terrain, readonly sites: Sites, readonly layout: TownLayout) {
    const hf = terrain.hf;
    const nr = net.roads.length;
    this.bestD = new Float64Array(nr); this.bestQ = new Int32Array(nr);
    // at() の 道路の判定で いちばん遠いもの: 橋の下 (hw+歩道+1.5)・トンネルの上 (hw+2)・路肩 (hw+verge)・線路わき (8)
    this.reach = 0;
    for (const r of net.roads) this.reach = Math.max(this.reach, r.hw + r.sec.sidewalk + 1.5, r.hw + 2, r.hw + SCALE.verge, r.type === 'railway' ? 8 : 0);
    this.x0 = hf.x0 + 8; this.z0 = hf.z0 + 8; this.x1 = hf.x0 + (hf.nx - 1) * hf.step - 8; this.z1 = hf.z0 + (hf.nz - 1) * hf.step - 8;
    // 水面の区間 (川・小川は 水面の半幅、用水路は コンクリートの外まで。暗渠・溜池の中は 除く)
    layout.waterways.forEach((w, n) => {
      const sp = WATER_SPEC[w.kind], ch = isChannel(w.kind), act = ch ? channelActive(layout, terrain, n) : null, half = ch ? sp.t : sp.hw;
      const bank = ch ? sp.t + sp.apron + BANK_W : sp.W;
      for (let k = 0; k < w.pts.length - 1; k++) {
        if (act && (!act[k] || !act[k + 1])) continue;
        const [ax, az] = w.pts[k], [bx, bz] = w.pts[k + 1];
        this.addSeg({ ax, az, bx, bz, w: half, bank });
      }
    });
    // 擁壁の線 (B)
    for (const w of terrain.walls) for (let k = 0; k < w.pts.length - 1; k++) {
      const a = w.pts[k], b = w.pts[k + 1], g: WSeg = { ax: a.x, az: a.z, bx: b.x, bz: b.z, w: 0.6, bank: 0.6 };
      this.index(this.rwall, Math.min(g.ax, g.bx) - 1, Math.min(g.az, g.bz) - 1, Math.max(g.ax, g.bx) + 1, Math.max(g.az, g.bz) + 1, g);
    }
    for (const l of layout.lots) this.index(this.lots, l.x, l.z, l.x + l.w, l.z + l.d, l);
    for (const r of net.roads) for (let i = 1; i < r.n; i++) if ((r.struct[i - 1] === 1) !== (r.struct[i] === 1)) this.portals.push({ x: r.x[i], z: r.z[i] });
  }

  private key(i: number, j: number) { return (j + 4096) * 8192 + (i + 4096); }
  private index<T>(m: Map<number, T[]>, x0: number, z0: number, x1: number, z1: number, v: T) {
    for (let i = Math.floor(x0 / CELL); i <= Math.floor(x1 / CELL); i++) for (let j = Math.floor(z0 / CELL); j <= Math.floor(z1 / CELL); j++) {
      const k = this.key(i, j); let a = m.get(k); if (!a) m.set(k, a = []); a.push(v);
    }
  }
  private addSeg(s: WSeg) { const b = s.bank; this.index(this.water, Math.min(s.ax, s.bx) - b, Math.min(s.az, s.bz) - b, Math.max(s.ax, s.bx) + b, Math.max(s.az, s.bz) + b, s); }
  /** 半径 rad にかかる 格子の中身 (同じ物が 2 度来ることがある: 呼ぶ側は 印を付けるだけ) */
  private near<T>(m: Map<number, T[]>, x: number, z: number, rad: number, cb: (v: T) => void) {
    for (let i = Math.floor((x - rad) / CELL); i <= Math.floor((x + rad) / CELL); i++) for (let j = Math.floor((z - rad) / CELL); j <= Math.floor((z + rad) / CELL); j++) {
      const a = m.get(this.key(i, j));
      if (a) for (let k = 0; k < a.length; k++) cb(a[k]);
    }
  }

  /** 建物 (と 段) を登録する (建物を置いた後)。段のある建物は 段の外形 */
  addBuildings(bs: { x0: number; z0: number; x1: number; z1: number; terrace?: { x0: number; z0: number; x1: number; z1: number } }[]) {
    for (const b of bs) {
      this.index(this.blds, b.x0, b.z0, b.x1, b.z1, { x0: b.x0, z0: b.z0, x1: b.x1, z1: b.z1, terrace: false });
      const t = b.terrace;
      if (t) this.index(this.blds, t.x0, t.z0, t.x1, t.z1, { x0: t.x0, z0: t.z0, x1: t.x1, z1: t.z1, terrace: true });
    }
  }

  /** 地点 (x, z) (と 半径 rad の中) にある 地面の種類 (Site のビット) */
  at(x: number, z: number, q: SiteQuery = {}): number {
    this.queries++;
    const rad = q.rad ?? 0, rr = rad + (q.roadRad ?? 0), own = q.own, hf = this.terrain.hf;
    const want = q.want ?? SITE_ALL;
    let m = 0;
    if (x < this.x0 + rad || x > this.x1 - rad || z < this.z0 + rad || z > this.z1 - rad) m |= Site.Outside;
    // ---- 水 (橋・暗渠で 覆われていれば 後で消す) ----
    if (want & (Site.Water | Site.Pond | Site.Levee)) {
      this.near(this.water, x, z, rad, (s) => {
        if ((m & (Site.Water | Site.Levee)) === (Site.Water | Site.Levee)) return;
        const d = segProject(x, z, s.ax, s.az, s.bx, s.bz).d;
        if (d < s.w + rad) m |= Site.Water;
        if (d < s.bank + rad && d + rad > s.w) m |= Site.Levee;
      });
      for (const p of this.layout.ponds) if (pondRho(p, x, z) < 1 + rad / Math.min(p.rx, p.rz)) m |= Site.Pond;
    }
    // ---- 地形の格子 (海・砂浜・街の区画・道路わき・急な斜面・坑口の穴) ----
    if (want & (Site.Sea | Site.Beach | Site.Block | Site.Bank | Site.Cliff | Site.Portal)) {
      const st = hf.step, R = Math.ceil(rad / st);
      const ci = Math.round((x - hf.x0) / st), cj = Math.round((z - hf.z0) / st);
      for (let dj = -R; dj <= R; dj++) for (let di = -R; di <= R; di++) {
        const i = ci + di, j = cj + dj;
        if (i < 0 || j < 0 || i >= hf.nx || j >= hf.nz) continue;
        const k = j * hf.nx + i, g = this.terrain.kind[k];
        if (g === Ground.Sea) m |= Site.Sea;
        else if (g === Ground.Sand) m |= Site.Beach;
        else if (g === Ground.Lot) m |= Site.Block;
        else if (g === Ground.Verge) m |= Site.Bank;
        else if (g === Ground.Rock) m |= Site.Cliff;
        if (this.terrain.holes[k]) m |= Site.Portal;
      }
    }
    // ---- 道路・線路。同じ高さの舗装 (橋の幅まで) は 下の水・海を覆う ----
    const WET = Site.Water | Site.Pond | Site.Levee | Site.Sea;
    if (want & (ROADS | Site.TunnelTop | Site.UnderDeck | Site.Deck) || m & WET) {
      const y = q.y ?? hf.sample(x, z);
      let covered = false;
      // 道路ごとに いちばん近い区間で決める (区間の端から測った 遠い距離で 歩道などと 誤らない)。階の違う区間は 別に見る
      const bestD = this.bestD, bestQ = this.bestQ, qn = this.queries, touched = this.touched;
      touched.length = 0;
      this.net.forEachNear(x, z, this.reach + rr, (r, k, t, d) => {
        const lv = r.level(k, t), j = Math.min(k + 1, r.n - 1), st = r.struct[k] && r.struct[j] ? r.struct[k] : 0, sw = r.sec.sidewalk;
        if (lv > y + LEVEL_SEP) {                                   // 上を通る道路 (橋・高架なら その下。盛土の道路は 横の法面)
          if (st === 2 && d <= r.hw + sw + 1.5 + rad) m |= Site.UnderDeck;
          return;
        }
        if (lv < y - LEVEL_SEP) {                                   // 下を通る道路 (トンネル・切通し・高架の下の道)
          if (st === 1 && d <= r.hw + 2 + rad) m |= Site.TunnelTop;
          return;
        }
        if (d <= r.hw + sw + 0.45) { covered = true; if (st === 2) m |= Site.Deck; }
        const ri = r.index;
        if (bestQ[ri] !== qn) { bestQ[ri] = qn; bestD[ri] = d; touched.push(r); }
        else if (d < bestD[ri]) bestD[ri] = d;
      });
      // 車道の上 (どれかの道路の舗装の内) は 車道: 交差点で 別の道路の歩道の帯が かぶっても 歩道にしない
      let onPave = false;
      for (const r of touched) if (r.type !== 'railway' && bestD[r.index] <= r.hw) onPave = true;
      for (const r of touched) {
        if (r === own) continue;
        const d = bestD[r.index], e = d - r.hw, sw = r.sec.sidewalk;
        if (r.type === 'railway') {
          if (e <= rr) m |= Site.Rail;
          if (e > 0 && d <= 8.0 + rad) m |= Site.RailSide;
          continue;
        }
        if (e <= rr) m |= Site.Road;
        if (onPave) continue;
        if (e > 0 && sw > 0 && e <= sw + rad) m |= Site.Sidewalk;
        if (e > 0 && sw <= 0 && e <= SCALE.verge + rad) m |= Site.Shoulder;
      }
      if (covered) m &= ~WET;
    }
    if (want & Site.Retaining) this.near(this.rwall, x, z, rad, (g) => { if (!(m & Site.Retaining) && segProject(x, z, g.ax, g.az, g.bx, g.bz).d < g.w + rad) m |= Site.Retaining; });
    if (want & Site.Portal && !(m & Site.Portal)) for (const p of this.portals) if ((p.x - x) ** 2 + (p.z - z) ** 2 < (PORTAL_R + rad) ** 2) { m |= Site.Portal; break; }
    // ---- 平らな場所 ----
    if (want & Site.Pad) for (const p of this.sites.pads) {
      const b = p.bbox;
      if (x < b[0] - rad || x > b[2] + rad || z < b[1] - rad || z > b[3] + rad) continue;
      if (padContains(p, x, z) || (rad > 0 && polyEdgeDist(p.poly, x, z).d < rad)) { m |= Site.Pad; break; }
    }
    // ---- 敷地・建物・段 ----
    if (want & (Site.Lot | Site.Yard)) this.near(this.lots, x, z, rad, (l) => { if (x > l.x - rad && x < l.x + l.w + rad && z > l.z - rad && z < l.z + l.d + rad) m |= l.use ? Site.Yard : Site.Lot; });
    if (want & (Site.Building | Site.Terrace)) this.near(this.blds, x, z, rad, (b) => { if (x > b.x0 - rad && x < b.x1 + rad && z > b.z0 - rad && z < b.z1 + rad) m |= b.terrace ? Site.Terrace : Site.Building; });
    return m;
  }

  /** 置いてはいけない種類 (0 なら 置いてよい) */
  bad(kind: PlaceKind, x: number, z: number, q: SiteQuery = {}, farRad?: number[]) {
    const p: PlaceRule = PLACE[kind];
    const all = this.at(x, z, { rad: p.rad, roadRad: p.roadRad, ...q, want: ~p.allow | (p.need ?? 0) });
    let m = all & ~p.allow;
    if (m) return m;
    if (p.need && !(all & p.need)) return SITE_MISSING;
    const far = p.far ?? [];
    for (let k = 0; k < far.length; k++) {
      const mask = far[k][0], r = farRad?.[k] ?? far[k][1];
      if ((m = this.at(x, z, { ...q, rad: r, roadRad: 0, want: mask }) & mask & ~p.allow)) return m;
    }
    return 0;
  }
  ok(kind: PlaceKind, x: number, z: number, q: SiteQuery = {}, farRad?: number[]) { return this.bad(kind, x, z, q, farRad) === 0; }

  /**
   * (x, z) に 向き (dx, dz) に沿って走る 車道があるか (交差点へ来る腕が あるか: 格子の端・T 字路の 突き当たり側には ない)。
   * 道路の名前は問わない (格子の外へ 別の道路として 続く所も ある)。鉄道は 数えない
   */
  armThere(x: number, z: number, dx: number, dz: number, y?: number) {
    let hit = false;
    this.net.forEachNear(x, z, this.net.maxHw + 1, (o, k, t, d) => {
      if (hit || o.type === 'railway' || d > o.hw || Math.abs(o.tx[k] * dx + o.tz[k] * dz) < 0.7) return;
      if (y === undefined || Math.abs(o.level(k, t) - y) <= LEVEL_SEP) hit = true;
    });
    return hit;
  }
}
