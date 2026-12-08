import type { QualityKey } from './quality';
import { CARS, type CarId } from './cars';
export type { QualityKey };
export type TimeOfDay = 'day' | 'sunset' | 'night';
export type Mode = 'free' | 'attack' | 'drift';
export type Assist = 'high' | 'low' | 'off' | 'drift';
export type SteerUI = 'wheel' | 'button';
export type StageKey = 'circuit' | 'town' | 'city';
export type TrafficKey = 'normal' | 'few' | 'off';
export type TrainsKey = 'many' | 'normal' | 'few' | 'off';
export type CourseKey = 'w-up' | 'w-down' | 'e-up' | 'e-down';
export const ASSIST_VALUE: Record<Assist, number> = { high: 1, low: 0.45, off: 0, drift: 0 };
/** ドリフトアシスト (カウンターステア自動 + 駆動維持) は「ドリフト」設定のときだけ */
export const DRIFT_ASSIST_VALUE: Record<Assist, number> = { high: 0, low: 0, off: 0, drift: 1 };

export interface Settings {
  quality: QualityKey;
  tod: TimeOfDay;
  mode: Mode;
  assist: Assist;
  steerUI: SteerUI;     // タッチのハンドル: 円形ハンドル / ◀▶ボタン
  stage: StageKey;      // サーキット / 潮見 (街)
  traffic: TrafficKey;  // 潮見: ほかの車の多さ
  trains: TrainsKey;    // 潮見: 電車の本数
  course: CourseKey;    // 潮見: 峠アタックのコース
  car: CarId;           // 乗る車
  driveMode: string;    // ドライブモード (車の spec.modes の id。その車にない id は 先頭へ)
}

const KEY = 'cockpit-drive-settings-v1';

export function loadSettings(): Settings {
  const d: Settings = { quality: 'auto', tod: 'day', mode: 'free', assist: 'high', steerUI: 'wheel', stage: 'town', traffic: 'normal', trains: 'normal', course: 'w-up', car: 'r33', driveMode: '' };
  try {
    const s = JSON.parse(localStorage.getItem(KEY) || '{}');
    const m = { ...d, ...s } as Settings;
    // 古い/壊れた保存値は既定値へ (未知のアシスト名などで物理が NaN になるのを防ぐ)
    if (!(m.assist in ASSIST_VALUE)) m.assist = d.assist;
    if (m.steerUI !== 'wheel' && m.steerUI !== 'button') m.steerUI = d.steerUI;
    if (m.mode !== 'free' && m.mode !== 'attack' && m.mode !== 'drift') m.mode = d.mode;
    if (m.stage !== 'circuit' && m.stage !== 'town' && m.stage !== 'city') m.stage = d.stage;
    if (!['normal', 'few', 'off'].includes(m.traffic)) m.traffic = d.traffic;
    if (!['many', 'normal', 'few', 'off'].includes(m.trains)) m.trains = d.trains;
    if (!['w-up', 'w-down', 'e-up', 'e-down'].includes(m.course)) m.course = d.course;
    if (!CARS.some((c) => c.id === m.car)) m.car = d.car;
    if (typeof m.driveMode !== 'string') m.driveMode = '';
    return m;
  } catch {
    return d;
  }
}

export function saveSettings(s: Settings) {
  try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* ignore */ }
}

export function loadBestDrift(): number {
  return parseFloat(localStorage.getItem('cockpit-drive-best-drift-v1') || '0') || 0;
}
export function saveBestDrift(v: number) {
  try { localStorage.setItem('cockpit-drive-best-drift-v1', String(v)); } catch { /* ignore */ }
}
export function loadBest(): number | null {
  const v = localStorage.getItem('cockpit-drive-best-v1');
  return v ? parseFloat(v) : null;
}
export function saveBest(t: number) {
  try { localStorage.setItem('cockpit-drive-best-v1', String(t)); } catch { /* ignore */ }
}
