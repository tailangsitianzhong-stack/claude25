export type QualityKey = 'auto' | 'low' | 'medium' | 'high';
export type TimeOfDay = 'day' | 'sunset' | 'night';
export type Mode = 'free' | 'attack';

export interface Settings {
  quality: QualityKey;
  tod: TimeOfDay;
  mode: Mode;
}

export interface QualityPreset {
  pixelRatioCap: number;
  shadows: boolean;
  shadowSize: number;
  mirrorW: number;
  mirrorEvery: number;
  trees: number;
}

export const PRESETS: Record<Exclude<QualityKey, 'auto'>, QualityPreset> = {
  low: { pixelRatioCap: 1, shadows: false, shadowSize: 1024, mirrorW: 192, mirrorEvery: 3, trees: 250 },
  medium: { pixelRatioCap: 1.5, shadows: true, shadowSize: 1024, mirrorW: 256, mirrorEvery: 2, trees: 650 },
  high: { pixelRatioCap: 2, shadows: true, shadowSize: 2048, mirrorW: 512, mirrorEvery: 1, trees: 1300 },
};

const KEY = 'cockpit-drive-settings-v1';

export function loadSettings(): Settings {
  const d: Settings = { quality: 'auto', tod: 'day', mode: 'free' };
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
