import type { QualityKey } from './quality';
export type { QualityKey };
export type TimeOfDay = 'day' | 'sunset' | 'night';
export type Mode = 'free' | 'attack';
export type Assist = 'high' | 'low' | 'off';
export type SteerUI = 'wheel' | 'button';
export const ASSIST_VALUE: Record<Assist, number> = { high: 1, low: 0.45, off: 0 };

export interface Settings {
  quality: QualityKey;
  tod: TimeOfDay;
  mode: Mode;
  assist: Assist;
  steerUI: SteerUI;     // タッチのハンドル: 円形ハンドル / ◀▶ボタン
}

const KEY = 'cockpit-drive-settings-v1';

export function loadSettings(): Settings {
  const d: Settings = { quality: 'auto', tod: 'day', mode: 'free', assist: 'high', steerUI: 'wheel' };
  try {
    const s = JSON.parse(localStorage.getItem(KEY) || '{}');
    return { ...d, ...s };
  } catch {
    return d;
  }
}

export function saveSettings(s: Settings) {
  try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* ignore */ }
}

export function loadBest(): number | null {
  const v = localStorage.getItem('cockpit-drive-best-v1');
  return v ? parseFloat(v) : null;
}
export function saveBest(t: number) {
  try { localStorage.setItem('cockpit-drive-best-v1', String(t)); } catch { /* ignore */ }
}
