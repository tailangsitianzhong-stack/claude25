/**
 * マップ移動 (C1): トンネルの奥の出入口を過ぎると 暗転 → 読み込み直し → 行き先の出入口から走り出す。
 * 読み込み直しの間に 引き継ぐもの (行き先・出入口・速さ) は sessionStorage に 1 回だけ置く。
 * 昼夜・画質・アシストなどの設定は いつもの保存 (localStorage) で そのまま引き継がれる。
 */
import type { Gate, MapKey } from './stage/stage';

export const MAP_INFO: Record<MapKey, { name: string; sub: string }> = {
  town: { name: '潮見', sub: '街・峠・海岸線・湾岸高速' },
  city: { name: '瑞都', sub: '山向こうの大都会 (建設中)' },
};

export interface Arrival {
  map: MapKey;
  gate: string;
  /** 前向きの速さ [m/s] */
  speed: number;
  /** どの出入口から来たか (ロード画面の表示) */
  from: string;
  at: number;
}

const KEY = 'cockpit-drive-travel-v1';
/** これより古い引き継ぎは使わない (読み込み直しが途中で止まった時など) */
const MAX_AGE_MS = 5 * 60 * 1000;

export function saveArrival(a: Arrival) {
  try { sessionStorage.setItem(KEY, JSON.stringify(a)); } catch { /* ignore */ }
}

/** 引き継ぎを読む (消さない)。読み込み中の表示に使う */
export function peekArrival(): Arrival | null {
  try {
    const a = JSON.parse(sessionStorage.getItem(KEY) || 'null') as Arrival | null;
    if (!a || typeof a.gate !== 'string' || !(a.map in MAP_INFO) || !(Date.now() - a.at < MAX_AGE_MS)) return null;
    return a;
  } catch { return null; }
}

/** 引き継ぎを読んで 消す (到着は 1 回だけ) */
export function takeArrival(): Arrival | null {
  const a = peekArrival();
  try { sessionStorage.removeItem(KEY); } catch { /* ignore */ }
  return a;
}

/** 出入口の 移動ゾーンの奥行き [m] (入口から先) */
export const GATE_DEPTH = 80;

/** (x, z) にいて 速度 (vx, vz) で進む車が 出入口 g の移動ゾーンへ入ったか (出ていく向きに進んでいる時だけ) */
export function inGate(g: Gate, x: number, z: number, vx: number, vz: number): boolean {
  const ax = x - g.x, az = z - g.z;
  const along = ax * g.dx + az * g.dz, lat = Math.abs(-ax * g.dz + az * g.dx);
  return along > 0 && along < GATE_DEPTH && lat < g.hw && vx * g.dx + vz * g.dz > 0.5;
}
