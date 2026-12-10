/** ステージ (コース) の共通の顔: 路面・高さ・当たり判定・スタートと復帰の位置 */
import type { Car, Surface } from '../car';

export interface Pose { x: number; z: number; heading: number }

export interface GroundInfo extends Surface {
  /** 路面の高さ */
  y: number;
  /** 勾配 dh/dx, dh/dz */
  gx: number; gz: number;
  onRoad: boolean;
  /** 海に落ちた */
  water: boolean;
  /** いま走っている道路の名前 (なければ空) */
  road: string;
}

/** マップ (ステージ) の種類。潮見 と 山向こうの大都会 (瑞都) は トンネルの出入口で行き来する */
export type MapKey = 'town' | 'city';

/**
 * マップ移動の出入口 (トンネルの奥)。(x, z) を過ぎて 向き (dx, dz) へ進むと 移動が始まる (横は ±hw の中)。
 * to: 行き先のマップと 出入口の id。arrive: ここから出てくる時の姿勢 (外へ向かって走り出す)
 */
export interface Gate {
  id: string;
  name: string;
  x: number; z: number;
  dx: number; dz: number;
  hw: number;
  to: { map: MapKey; gate: string };
  arrive: Pose & { y: number };
}

export interface Stage {
  readonly kind: 'circuit' | 'town' | 'city';
  /** マップ移動の出入口 */
  readonly gates?: readonly Gate[];
  ground(x: number, z: number, out: GroundInfo): GroundInfo;
  /** 壁・ガードレールとの衝突。戻り値は衝突速度 [m/s] */
  collide(car: Car): number;
  start(): Pose;
  /** いちばん近い道路の上へ。向きは今の向きに近い方 */
  respawn(x: number, z: number, heading: number): Pose;
  /** 車のいまの高さを知らせる (立体交差のあるステージだけ) */
  setLevel?(y: number | null): void;
}

export const newGround = (): GroundInfo => ({ mu: 1.1, rolling: 0, y: 0, gx: 0, gz: 0, onRoad: true, water: false, road: '' });
