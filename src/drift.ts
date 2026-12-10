/**
 * ドリフトの判定と採点
 *
 * - 判定: 車体スリップ角 β が約11°以上、速度40km/h以上が0.35秒続くとドリフト開始。
 *   β が約6°を切るか、速度が25km/h未満が0.8秒続くと終了して得点が確定する
 * - 得点 = Σ (角度[°](最大60) × 速度[km/h](最大160) × 0.05) × コンボ倍率 [点/秒]
 *   コンボ: 終了から3秒以内に次のドリフトを始めると倍率が +0.5 ずつ上がる (最大 ×3.0)
 * - 切り返し (β の向きが入れ替わる) で +150 点 × コンボ
 * - 壁への衝突・スピン・路外では、その連続ドリフトの得点は無効 (コンボも切れる)
 */
export type DriftEvent =
  | { type: 'bank'; points: number; combo: number }
  | { type: 'fail'; reason: string }
  | { type: 'start'; combo: number }
  | { type: 'switch'; points: number };

const ENTER_BETA = 0.2, KEEP_BETA = 0.1;
const ENTER_KMH = 40, KEEP_KMH = 25;

export class DriftScore {
  total = 0;
  chain = 0;            // いま続いているドリフトの得点 (倍率込み)
  combo = 0;            // 0=なし, 1.. = 連続回数
  active = false;
  angle = 0;            // [°]
  private enter = 0;
  private grace = 0;
  private sinceEnd = 99;
  private sign = 0;

  get multiplier() { return 1 + Math.min(this.combo - 1, 4) * 0.5; }

  reset() { this.total = this.chain = this.combo = this.angle = 0; this.active = false; this.enter = this.grace = 0; this.sinceEnd = 99; this.sign = 0; }

  /** @param beta 車体スリップ角 [rad] (右旋回で負)  @param kmh 速度  @param ok 路上で走行中 */
  update(dt: number, beta: number, kmh: number, ok: boolean): DriftEvent | null {
    const a = Math.abs(beta);
    this.angle = this.active ? a * 57.3 : 0;
    if (Math.abs(beta) > 1.3 && kmh > 15 && this.active) return this.fail('SPIN');
    if (!ok && this.active) return this.fail('OFF');
    let ev: DriftEvent | null = null;

    if (!this.active) {
      this.sinceEnd += dt;
      if (this.sinceEnd > 3) this.combo = 0;
      if (ok && a > ENTER_BETA && kmh > ENTER_KMH && a < 1.3) {
        this.enter += dt;
        if (this.enter > 0.35) {
          this.active = true; this.chain = 0; this.grace = 0; this.enter = 0;
          this.combo = this.sinceEnd < 3 ? Math.min(this.combo + 1, 5) : 1;
          this.sign = Math.sign(beta);
          ev = { type: 'start', combo: this.combo };
        }
      } else this.enter = Math.max(0, this.enter - dt * 2);
      return ev;
    }

    if (a > KEEP_BETA && kmh > KEEP_KMH) {
      this.grace = 0;
      this.chain += Math.min(a * 57.3, 60) * Math.min(kmh, 160) * 0.05 * this.multiplier * dt;
      if (a > ENTER_BETA && Math.sign(beta) !== this.sign) {      // 切り返し
        this.sign = Math.sign(beta);
        const pts = 150 * this.multiplier;
        this.chain += pts;
        ev = { type: 'switch', points: Math.round(pts) };
      }
    } else {
      this.grace += dt;
      if (this.grace > 0.8) {
        this.active = false; this.sinceEnd = 0;
        const pts = Math.round(this.chain);
        if (pts >= 50) { this.total += pts; ev = { type: 'bank', points: pts, combo: this.combo }; }
        else this.combo = Math.max(0, this.combo - 1);
        this.chain = 0;
      }
    }
    return ev;
  }

  /** 衝突・スピン・路外: 続いているドリフトを無効にする */
  fail(reason: string): DriftEvent | null {
    if (!this.active) { this.combo = 0; return null; }
    this.active = false; this.chain = 0; this.combo = 0; this.sinceEnd = 99; this.enter = this.grace = 0;
    return { type: 'fail', reason };
  }
}
