/**
 * マップの定義 (C2)。潮見と瑞都は 同じ仕組み (道路網・地形・敷地・建物・小物・木・交通・電車) で作り、
 * マップごとに違う所 (土地・道路の配置・区域・建物の高さ・平らな場所・田畑・信号・出入口) を ここで渡す。
 */
import type { Gate, MapKey } from '../stage';
import type { Road, RoadNetwork } from '../roads';
import { buildTownLayout, TOWN_LAND, type Land, type Lot, type TownLayout, type Zone } from './layout';
import { planSites, type Sites } from './sites';
import { planFarm, type Farm } from './farm';
import { townSignalized } from './traffic';
import { roadGate } from './gates';
import type { TownStage } from './index';
import type { Extras } from './extras';
import type { RailSide } from './rail-side';

export interface MapDef extends Land {
  key: MapKey;
  name: string;
  /** 道路・水系・街区・名所 */
  layout(): TownLayout;
  /** 区域 (建物の種類と密度) */
  zoneAt(layout: TownLayout, x: number, z: number): Zone;
  /** 敷地を置かない円 (神社の丘など) */
  keepOut: { x: number; z: number; r: number }[];
  /** 線路のそばの敷地を 長方形との距離で選ぶ (なければ 中心からの円: 潮見) */
  railRect?: boolean;
  /** 中心部 (cbd) の階数: base + ⌊乱数² × extra × (1 − 中心からの距離 / radius)⌋ + ⌊乱数 × jitter⌋ */
  cbdFloors: { base: number; extra: number; radius: number; jitter: number };
  /** 平らな場所 (PA・駐車場・港など) */
  sites(layout: TownLayout, net: RoadNetwork): Sites;
  /** 田畑と農家 (なければ 空) */
  farm(stage: TownStage): Farm;
  /** 信号のある交差点 */
  signalized(a: Road, b: Road): boolean;
  /** 交差点 (x, z) の信号の周期 (0 = ふつう、2 = スクランブル)。なければ 0 */
  signalPlan?(x: number, z: number): number;
  /** 格子の外の 信号を描く道路 (斜めの大通りなど) */
  freeSignals?: string[];
  /**
   * 街区の割り付け (C4)。格子の 1 区画 (道路・歩道・後退の内側 x0..x1, z0..z1) に 敷地を足して true を返すと
   * ふつうの割り付け (外周の列 + 内側) をしない。false なら ふつうの割り付け
   */
  planBlock?(ctx: BlockCtx): boolean;
  /** マップ移動の出入口 */
  gates(stage: TownStage): Gate[];
  /** 追加の物 (C5: 歩行者天国・モール)。道路沿いの物の後、当たり判定を作る前に呼ぶ */
  extras?(stage: TownStage): Extras;
  /** 線路ぎわ (駅・架線柱)。なければ 潮見の形 (planRailSide) */
  railSide?(stage: TownStage): RailSide | null;
}

export interface BlockCtx {
  layout: TownLayout; net: RoadNetwork; zone: Zone;
  /** 区画の番号 (格子の x, z の何番目) */
  a: number; b: number;
  x0: number; z0: number; x1: number; z1: number;
  lots: Lot[];
  /** 敷地が 道路・川・線路・置かない円に かからないか (最後の選別と同じ) */
  clear(x0: number, z0: number, x1: number, z1: number): boolean;
}

export const emptyFarm = (): Farm => ({ steads: [], greenhouses: [], scarecrows: [], pumps: [], walls: [], clears: [] });

/** 区域: 旧市街 (北西の長方形)、中心から 340 m は中心部、680 m までは中層、その外は住宅地 */
function townZone(layout: TownLayout, x: number, z: number): Zone {
  const T = layout.town, d = Math.hypot(x - T.cbd[0], z - T.cbd[1]);
  if (x > -840 && x < -240 && z > -840 && z < -480) return 'old';
  if (d < 340) return 'cbd'; if (d < 680) return 'mixed'; return 'res';
}

/** 潮見 */
export const TOWN_DEF: MapDef = {
  ...TOWN_LAND,
  key: 'town',
  name: '潮見',
  layout: buildTownLayout,
  zoneAt: townZone,
  keepOut: [{ x: -700, z: -470, r: 70 }],                   // 神社の丘
  cbdFloors: { base: 4, extra: 16, radius: 420, jitter: 3 },
  sites: planSites,
  farm: planFarm,
  signalized: townSignalized,
  gates: (st) => {
    // 西の端のトンネル 3 本 → 瑞都の東の端: 湾岸高速は西へ (s の減る向き)、旧道・岬トンネルは 西へ (s の増える向き)
    const road = (id: string) => st.net.roads.find((r) => r.id === id);
    const out: Gate[] = [];
    const exp = road('exp');
    if (exp) out.push(roadGate(exp, 'exp', '湾岸高速 (西・瑞都方面)', 120, -1, 200, { map: 'city', gate: 'exp' }));
    for (const [id, name, to] of [['kyudo', '西峠 旧道 (西・瑞都方面)', 'pass'], ['misaki', '岬トンネル (西・瑞都方面)', 'coast']] as const) {
      const r = road(id);
      if (r) out.push(roadGate(r, id, name, r.length - 120, 1, r.length - 200, { map: 'city', gate: to }));
    }
    return out;
  },
};
