/**
 * マップごとの追加の物 (C5): 歩行者天国 (石畳・ボラード・ベンチ・植え込み・アーケード・入口のゲート) と
 * ショッピングモール (平面駐車場・屋上駐車場の 止まっている車・看板・生け垣)。
 * データだけ (three.js に依存しない)。描画は extras-scene.ts、当たり判定は walls (道路網の壁へ)。
 */
import type { Wall } from '../roads';
import type { Prop } from './blocks';

/** 歩行者天国の 1 区間 (x0..x1 の東西の通り、中心 z、幅 w)。アーケードは x の範囲 */
export interface Promenade { name: string; x0: number; x1: number; z: number; w: number; arcade: boolean }

/**
 * ショッピングモールの建物 (Building.mall)。外形は Building の x0..z1、階数 × 階高の上が 屋上駐車場。
 * ramp: 屋上へ上がる斜路の棟 (外形の外に付く)。entrances: 出入口 (辺 0 = 北 z0, 1 = 東 x1, 2 = 南 z1, 3 = 西 x0、辺の上の位置 0..1)
 */
export interface MallSpec { name: string; ramp: [number, number, number, number]; entrances: { side: number; at: number }[]; skylight: [number, number, number, number] }

/** 止まっている車 (平面・屋上の駐車場) */
export interface StaticCar { kind: number; color: number; x: number; y: number; z: number; heading: number }

/** 四角の面 (4 点、外から見て反時計回り) */
export type Quad3 = [number, number, number][];

export interface Arcade { x0: number; x1: number; z0: number; z1: number; /** 屋根の付け根の高さ */ y: number }
export interface ArchGate { x: number; z: number; y: number; /** 通りの向き (入ってくる向き) */ dx: number; dz: number; span: number; name: string }
export interface Sign { x: number; y: number; z: number; /** 表の向き */ nx: number; nz: number; w: number; h: number; text: string; sub: string; color: string }
/**
 * 夜に光る看板 (C8)。kind 'v' = 縦長 (突き出し看板・袖看板)、'h' = 横長 (店先の帯・屋上の広告塔)。
 * 中心 (x,y,z)・表の向き (nx,nz)・幅 w・高さ h。design = 絵の番号 (縦 8 種・横 16 種)。both = 裏にも絵。
 * back = 箱の厚み (0 で なし)。post = 屋上の広告塔の 脚の長さ (看板の下から屋上まで)。blink = 点滅
 */
export interface Neon { kind: 'v' | 'h'; x: number; y: number; z: number; nx: number; nz: number; w: number; h: number; design: number; both: boolean; back: number; post: number; blink: boolean; /** 突き出し看板: 壁への向き */ toWall?: [number, number] }
export interface Hedge { ax: number; az: number; bx: number; bz: number; y: number }

export interface Extras {
  /** 石畳 */
  paving: Quad3[];
  bollards: Prop[];
  benches: Prop[];
  /** 植え込み (木つき) */
  planters: Prop[];
  arcades: Arcade[];
  gates: ArchGate[];
  /** 生け垣 (駐車場のふち) */
  hedges: Hedge[];
  cars: StaticCar[];
  signs: Sign[];
  /** 夜に光る看板 (C8: 商業地と歩行者天国) */
  neon: Neon[];
  /** 看板の柱 (モールの入口の 塔の看板) */
  pylons: { x: number; z: number; y: number; h: number; sign: Sign }[];
  walls: Wall[];
  /**
   * 動かない箱 (止まっている車・ボラード)。壁の線分は 車の角しか調べないので、細い柱や 車の幅より狭い面に
   * まっすぐ当たると すり抜ける。箱どうしの判定 (Car.collideBox) で 両方の角を調べる
   */
  boxes: StaticBox[];
}
/** 中心・前向き (ux,uz)・半長・半幅・高さ (路面) */
export interface StaticBox { x: number; z: number; ux: number; uz: number; hl: number; hw: number; y: number }

export const emptyExtras = (): Extras => ({ paving: [], bollards: [], benches: [], planters: [], arcades: [], gates: [], hedges: [], cars: [], signs: [], neon: [], pylons: [], walls: [], boxes: [] });

/** 動かない箱の 格子の索引 (16 m) */
export class BoxIndex {
  private cells = new Map<number, StaticBox[]>();
  constructor(boxes: StaticBox[]) {
    for (const b of boxes) {
      const r = Math.hypot(b.hl, b.hw) + 3;   // 車の半分の長さぶん 広く (中心のセルだけ見ればよい)
      for (let i = Math.floor((b.x - r) / 16); i <= Math.floor((b.x + r) / 16); i++) for (let j = Math.floor((b.z - r) / 16); j <= Math.floor((b.z + r) / 16); j++) {
        const k = i * 100003 + j; let l = this.cells.get(k); if (!l) { l = []; this.cells.set(k, l); } l.push(b);
      }
    }
  }
  near(x: number, z: number, f: (b: StaticBox) => void) {
    const l = this.cells.get(Math.floor(x / 16) * 100003 + Math.floor(z / 16));
    if (l) for (const b of l) f(b);
  }
  get size() { return this.cells.size; }
}

/** ボラードの寸法 (直径 0.3 m・高さ 0.9 m)。間隔は 中心で 1.5 m (すき間 1.2 m < 車の幅 1.78 m) */
export const BOLLARD = { r: 0.15, h: 0.9, pitch: 1.5 };

/** 柱の当たり判定 (正方形 4 辺)。y があれば その上下だけ */
export function boxWalls(walls: Wall[], x: number, z: number, hx: number, hz: number, y?: number, rot = 0) {
  const c = Math.cos(rot), s = Math.sin(rot), yy = y === undefined ? {} : { y0: y - 2, y1: y + 8 };
  const P = (a: number, b: number) => [x + a * c - b * s, z + a * s + b * c];
  const pts = [P(-hx, -hz), P(hx, -hz), P(hx, hz), P(-hx, hz)];
  for (let k = 0; k < 4; k++) { const [ax, az] = pts[k], [bx, bz] = pts[(k + 1) % 4]; walls.push({ ax, az, bx, bz, ...yy }); }
}

/** モールの入口の 吹き抜け (外へ張り出す ガラスの箱) の外形。描画と当たり判定で共通 */
export const ATRIUM = { w: 24, out: 1.5, floors: 2 };
export function mallAtria(b: { x0: number; z0: number; x1: number; z1: number; mall?: MallSpec }): [number, number, number, number][] {
  const out: [number, number, number, number][] = [], h = ATRIUM.w / 2, o = ATRIUM.out;
  for (const e of b.mall?.entrances ?? []) {
    const x = b.x0 + (b.x1 - b.x0) * e.at, z = b.z0 + (b.z1 - b.z0) * e.at;
    if (e.side === 0) out.push([x - h, b.z0 - o, x + h, b.z0]);
    else if (e.side === 2) out.push([x - h, b.z1, x + h, b.z1 + o]);
    else if (e.side === 1) out.push([b.x1, z - h, b.x1 + o, z + h]);
    else out.push([b.x0 - o, z - h, b.x0, z + h]);
  }
  return out;
}
