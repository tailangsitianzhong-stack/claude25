/**
 * 画質ティアと自動調整
 *
 * 方針
 * - 画質は「ティア」(0=最低 .. 5=最高) の段階で管理し、各ティアが解像度・影・ミラー・木の本数をまとめて決める
 * - 自動モードはフレーム時間を2秒窓で計測し、
 *     遅い → すぐ下げる (極端に遅ければ2段)
 *     余裕がある状態が続く → ゆっくり上げる
 *   上げた直後に落ちたら、そのティアを「天井」として当分上げない (上げ下げのループ防止)
 * - 画面のリフレッシュレートを推定し、30Hz 制限の端末 (iOS 低電力モード等) では 30fps を目標にする
 * - ティア変更直後の 1 秒はシェーダ再コンパイルの引っかかりなので計測しない
 */

export interface Tier {
  pixelRatio: number;   // devicePixelRatio の上限
  shadows: boolean;
  shadowSize: number;
  softShadows: boolean;
  mirrorW: number;      // ミラー描画幅 (高さは自動)
  mirrorEvery: number;  // 何フレームに1回ミラーを描くか
  trees: number;
  /** 街のステージ: 描画距離 / 細かい地形の範囲 / 区画線・ガードレールの範囲 [m] */
  drawDist: number;
  nearDist: number;
  detailDist: number;
  label: string;
}

export const TIERS: Tier[] = [
  { pixelRatio: 0.75, shadows: false, shadowSize: 512, softShadows: false, mirrorW: 160, mirrorEvery: 4, trees: 150, drawDist: 600, nearDist: 200, detailDist: 220, label: '最低' },
  { pixelRatio: 1.0, shadows: false, shadowSize: 512, softShadows: false, mirrorW: 192, mirrorEvery: 3, trees: 300, drawDist: 750, nearDist: 250, detailDist: 280, label: '低' },
  { pixelRatio: 1.25, shadows: false, shadowSize: 1024, softShadows: false, mirrorW: 256, mirrorEvery: 2, trees: 500, drawDist: 900, nearDist: 300, detailDist: 340, label: '中-' },
  { pixelRatio: 1.5, shadows: true, shadowSize: 1024, softShadows: false, mirrorW: 256, mirrorEvery: 2, trees: 700, drawDist: 1100, nearDist: 350, detailDist: 400, label: '中' },
  { pixelRatio: 2.0, shadows: true, shadowSize: 1024, softShadows: false, mirrorW: 384, mirrorEvery: 1, trees: 1000, drawDist: 1300, nearDist: 400, detailDist: 450, label: '高-' },
  { pixelRatio: 2.0, shadows: true, shadowSize: 2048, softShadows: true, mirrorW: 512, mirrorEvery: 1, trees: 1300, drawDist: 1500, nearDist: 450, detailDist: 520, label: '高' },
];

export type QualityKey = 'auto' | 'low' | 'medium' | 'high';
const FIXED: Record<Exclude<QualityKey, 'auto'>, number> = { low: 1, medium: 3, high: 5 };

const WINDOW = 2.0;

export class QualityManager {
  tier = 3;
  auto = true;
  refreshHz = 60;
  lastFps = 60;

  private ceiling = TIERS.length - 1;
  private ceilingUntil = 0;
  private sinceChange = 0;
  private lastChangeWasUp = false;
  private winTime = 0;
  private winFrames = 0;
  private goodWindows = 0;
  private badWindows = 0;
  private clock = 0;

  constructor(private apply: (t: Tier) => void, private isTouch: boolean) {}

  setMode(key: QualityKey) {
    this.auto = key === 'auto';
    this.ceiling = TIERS.length - 1;
    this.ceilingUntil = 0;
    this.set(key === 'auto' ? (this.isTouch ? 3 : 4) : FIXED[key], false);
  }

  get current() { return TIERS[this.tier]; }

  /** 毎フレーム呼ぶ。active=プレイ中 (メニュー中は計測しない) */
  frame(dt: number, active: boolean) {
    this.clock += dt;
    this.sinceChange += dt;
    if (!active || dt > 0.25) return;           // タブ復帰などの異常値は捨てる
    this.winTime += dt; this.winFrames++;
    if (this.winTime < WINDOW) return;
    const fps = this.winFrames / this.winTime;
    this.lastFps = fps;
    this.winTime = 0; this.winFrames = 0;
    if (!this.auto || this.sinceChange < 1) return;

    const target = this.refreshHz < 45 ? 30 : 60;
    if (fps < target * 0.6 && this.tier > 0) {
      this.down(2);
    } else if (fps < target * 0.86) {
      this.goodWindows = 0;
      if (++this.badWindows >= 2 && this.tier > 0) this.down(1);
    } else {
      this.badWindows = 0;
      const headroom = fps >= Math.min(this.refreshHz, 60) * 0.95;
      this.goodWindows = headroom ? this.goodWindows + 1 : 0;
      if (this.clock > this.ceilingUntil) this.ceiling = TIERS.length - 1;
      if (this.goodWindows >= 4 && this.sinceChange > 8 && this.tier < this.ceiling) this.set(this.tier + 1, true);
    }
  }

  private down(n: number) {
    // 上げた直後に落ちたなら、元のティアを天井にして 90 秒は上げない
    if (this.lastChangeWasUp && this.sinceChange < 15) {
      this.ceiling = this.tier - 1;
      this.ceilingUntil = this.clock + 90;
    }
    this.set(Math.max(0, this.tier - n), false);
  }

  private set(t: number, up: boolean) {
    this.tier = t;
    this.lastChangeWasUp = up;
    this.sinceChange = 0;
    this.goodWindows = this.badWindows = 0;
    this.winTime = 0; this.winFrames = 0;
    this.apply(TIERS[t]);
  }

  /**
   * 起動時 (まだ何も描いていない状態) に rAF 間隔を測ってリフレッシュレートを推定する。
   * 描画中に測ると「重くて30fps」と「30Hz制限の端末」を区別できないため。
   */
  static calibrate(frames = 36): Promise<number> {
    return new Promise((resolve) => {
      const iv: number[] = [];
      let last = 0;
      const tick = (t: number) => {
        if (last) iv.push(t - last);
        last = t;
        if (iv.length < frames) { requestAnimationFrame(tick); return; }
        const s = iv.sort((a, b) => a - b);
        const hz = 1000 / s[Math.floor(s.length / 2)];
        resolve([30, 60, 90, 120, 144].reduce((p, c) => (Math.abs(c - hz) < Math.abs(p - hz) ? c : p)));
      };
      requestAnimationFrame(tick);
      setTimeout(() => resolve(60), 2000);      // バックグラウンドタブ等で rAF が来ない場合
    });
  }
}
