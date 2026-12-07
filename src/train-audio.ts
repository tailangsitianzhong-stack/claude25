/**
 * 電車の走行音 (すべてコードで合成。音声ファイルなし)。
 *
 * 実際の通勤電車の音を 聞き分けて 部品に分け、それぞれを合成して重ねる:
 *  - 継ぎ目の「ガタン・ゴトン」: レールの 25 m ごとの継ぎ目を 車軸 (1 両 4 本) が 1 本ずつ乗り越えるたびに 短い打撃音。
 *    台車の 2 軸が 2.1 m 離れているので 「タタン・タタン」の 2 つ組になる。速いほど 間隔がつまる
 *  - 走行音 (ゴォー): 車輪とレールの転がり音。速さに応じて 音量と 帯域が上がる広帯域ノイズ + 床下の低いうなり
 *  - インバータ (VVVF) の「ドレミファソラシド」: 加速中は 速さに合わせて 音階を階段状に上がる電子音
 *    (主電動機の磁励音)。減速 (回生ブレーキ) では 音階を下る音。惰行 (ノッチ オフ) ではほぼ無音
 *  - ブレーキ: 止まる直前の 車輪の「キィー」という高い摩擦音と、停止・発車での空気の「プシュー」
 *  - 風切り: 近くを高速で通るときの 「ゴッ」という圧力変化
 *  - ドップラー効果: 近づく間は高く、遠ざかる間は低く。左右の定位は 運転者の向きから
 * 距離で小さくなり、300 m 先で 消える。
 */
import type { Road } from './stage/roads';
import { railFrame } from './stage/town/rail-profile';
import { CAR } from './stage/town/train-model';
import { TRAIN_LEN, trainLat, VMAX, type Train } from './stage/town/trains';

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const SOUND_V = 343;
/** レールの継ぎ目の間隔 [m] (定尺レール 25 m) */
export const JOINT = 25;
/** インバータの音階 (長音階の半音数) */
const SCALE = [0, 2, 4, 5, 7, 9, 11];
/** この距離より遠い電車の音は出さない [m] */
export const HEAR = 320;

/** 連続して鳴る部分の状態 (毎フレーム 渡す)。電車が聞こえなければ null */
export interface TrainEmit {
  /** 0..1: 距離による音量 */
  gain: number;
  /** −1 (左) .. 1 (右) */
  pan: number;
  /** ドップラーの周波数の倍率 (近づく > 1) */
  doppler: number;
  /** 速さ [m/s] */
  v: number;
  /** 'power' 加速 / 'regen' 減速 / 'coast' 惰行 / 'idle' 停車 */
  drive: 'power' | 'regen' | 'coast' | 'idle';
  /** 0..1: 線路にごく近い (風切りの強さ) */
  near: number;
  /** 止まる直前の ブレーキの きしみ 0..1 */
  squeal: number;
  /** 聞き手との距離 [m] (遠いほど高域が減る) */
  dist: number;
}

/** 継ぎ目を乗り越えた 1 軸ぶんの打撃 */
export interface TrainClick { gain: number; pan: number; v: number }

export class TrainAudio {
  private bus: GainNode; private distF: BiquadFilterNode; private panner: StereoPannerNode;
  private rollF: BiquadFilterNode; private rollG: GainNode;
  private rumbleG: GainNode; private rumbleOsc: OscillatorNode;
  private windF: BiquadFilterNode; private windG: GainNode;
  private motorO: OscillatorNode[] = []; private motorG: GainNode; private motorF: BiquadFilterNode;
  private sqF: BiquadFilterNode; private sqG: GainNode;

  constructor(private ctx: AudioContext, out: AudioNode, private noise: AudioBuffer) {
    this.bus = ctx.createGain(); this.bus.gain.value = 0;
    this.panner = ctx.createStereoPanner();
    this.distF = ctx.createBiquadFilter(); this.distF.type = 'lowpass'; this.distF.frequency.value = 9000; this.distF.Q.value = 0.4;
    this.bus.connect(this.distF).connect(this.panner).connect(out);
    const noiseSrc = () => { const s = ctx.createBufferSource(); s.buffer = noise; s.loop = true; s.start(0, Math.random() * 1.5); return s; };

    // 転がり音
    this.rollF = ctx.createBiquadFilter(); this.rollF.type = 'bandpass'; this.rollF.frequency.value = 500; this.rollF.Q.value = 0.35;
    this.rollG = ctx.createGain(); this.rollG.gain.value = 0;
    noiseSrc().connect(this.rollF).connect(this.rollG).connect(this.bus);
    // 床下のうなり
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 150;
    this.rumbleG = ctx.createGain(); this.rumbleG.gain.value = 0;
    noiseSrc().connect(lp).connect(this.rumbleG).connect(this.bus);
    this.rumbleOsc = ctx.createOscillator(); this.rumbleOsc.type = 'sawtooth'; this.rumbleOsc.frequency.value = 60;
    const rlp = ctx.createBiquadFilter(); rlp.type = 'lowpass'; rlp.frequency.value = 200;
    const rg = ctx.createGain(); rg.gain.value = 0.35;
    this.rumbleOsc.connect(rlp).connect(rg).connect(this.rumbleG); this.rumbleOsc.start();
    // 風切り
    this.windF = ctx.createBiquadFilter(); this.windF.type = 'bandpass'; this.windF.frequency.value = 700; this.windF.Q.value = 0.5;
    this.windG = ctx.createGain(); this.windG.gain.value = 0;
    noiseSrc().connect(this.windF).connect(this.windG).connect(this.bus);
    // インバータ音: のこぎり波 + 矩形波 (1 オクターブ上) + 三角波 (1 オクターブ下) を 帯域で丸める
    this.motorF = ctx.createBiquadFilter(); this.motorF.type = 'lowpass'; this.motorF.frequency.value = 2600; this.motorF.Q.value = 1.2;
    this.motorG = ctx.createGain(); this.motorG.gain.value = 0;
    this.motorF.connect(this.motorG).connect(this.bus);
    for (const [type, mul, g] of [['sawtooth', 1, 0.3], ['square', 2, 0.05], ['sine', 1, 0.6], ['triangle', 0.5, 0.25]] as const) {
      const o = ctx.createOscillator(); o.type = type; o.frequency.value = 220 * mul; (o as OscillatorNode & { mul: number }).mul = mul;
      const og = ctx.createGain(); og.gain.value = g;
      o.connect(og).connect(this.motorF); o.start(); this.motorO.push(o);
    }
    // ブレーキのきしみ
    this.sqF = ctx.createBiquadFilter(); this.sqF.type = 'bandpass'; this.sqF.frequency.value = 3000; this.sqF.Q.value = 14;
    this.sqG = ctx.createGain(); this.sqG.gain.value = 0;
    noiseSrc().connect(this.sqF).connect(this.sqG).connect(this.bus);
  }

  /** 毎フレーム。e が null なら 聞こえない (音量を 0 へ) */
  update(e: TrainEmit | null) {
    const ctx = this.ctx, now = ctx.currentTime;
    if (!e) { this.bus.gain.setTargetAtTime(0, now, 0.15); this.motorG.gain.setTargetAtTime(0, now, 0.1); this.sqG.gain.setTargetAtTime(0, now, 0.1); return; }
    const d = e.doppler, vn = clamp(e.v / VMAX, 0, 1.4);
    this.bus.gain.setTargetAtTime(e.gain, now, 0.12);
    this.distF.frequency.setTargetAtTime(500 + 9500 / (1 + (e.dist / 45) ** 1.3), now, 0.12);
    this.panner.pan.setTargetAtTime(e.pan, now, 0.1);
    // 転がり音: 速いほど 大きく 高く
    this.rollG.gain.setTargetAtTime(0.75 * vn ** 1.3, now, 0.15);
    this.rollF.frequency.setTargetAtTime((300 + 1300 * vn) * d, now, 0.1);
    this.rumbleG.gain.setTargetAtTime(0.75 * vn ** 1.1, now, 0.15);
    this.rumbleOsc.frequency.setTargetAtTime((38 + 40 * vn) * d, now, 0.1);
    this.windG.gain.setTargetAtTime(0.9 * vn ** 2 * e.near ** 2, now, 0.08);
    this.windF.frequency.setTargetAtTime((500 + 700 * vn) * d, now, 0.1);
    // インバータ: 速さを 音階の段に直し、段が変わるとき 少しだけ なめらかにつなぐ
    if (e.drive === 'power' || e.drive === 'regen') {
      const i = Math.floor(e.v * 1.05 + (e.drive === 'regen' ? 0.5 : 0));
      const semis = SCALE[i % 7] + 12 * Math.floor(i / 7);
      const f = 196 * 2 ** (semis / 12) * d;
      for (const o of this.motorO) o.frequency.setTargetAtTime(f * (o as OscillatorNode & { mul: number }).mul, now, 0.025);
      this.motorF.frequency.setTargetAtTime(1100 + 1400 * vn, now, 0.1);
    }
    const mg = e.drive === 'power' ? 0.09 : e.drive === 'regen' ? 0.06 : e.drive === 'coast' ? 0.012 : 0;
    this.motorG.gain.setTargetAtTime(mg * clamp(e.v / 1.2, 0, 1), now, e.drive === 'coast' ? 0.5 : 0.06);
    // ブレーキのきしみ: 低速で止まる直前だけ
    this.sqG.gain.setTargetAtTime(0.075 * e.squeal, now, 0.12);
    this.sqF.frequency.setTargetAtTime((2300 + 1300 * clamp(e.v / 8, 0, 1)) * d, now, 0.1);
  }

  /** 継ぎ目の打撃 (1 軸): 鋭い立ち上がり (広帯域) + レールの金属の響き + 台車の低い「ゴトッ」(車体・床の共鳴) */
  click(c: TrainClick) {
    const ctx = this.ctx, t = ctx.currentTime;
    const v = clamp(c.v / VMAX, 0.15, 1.3), g = c.gain * (0.5 + 0.5 * v);
    const pan = ctx.createStereoPanner(); pan.pan.value = c.pan; pan.connect(this.bus);
    const env = (peak: number, att: number, dec: number) => {
      const e = ctx.createGain(); e.gain.setValueAtTime(0, t); e.gain.linearRampToValueAtTime(peak, t + att);
      e.gain.exponentialRampToValueAtTime(0.0008, t + att + dec); e.connect(pan); return e;
    };
    // 立ち上がりの「カッ」: 高域の短いノイズ
    const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 1400;
    const sh = ctx.createBufferSource(); sh.buffer = this.noise; sh.start(t, Math.random() * 1.5, 0.05);
    sh.connect(hp).connect(env(g * 0.9, 0.0008, 0.018));
    // レールの響き: 少し長く鳴る 2 つの帯域 (継ぎ目ごとに 少し変える)
    for (const [f, q, pk, dec] of [[850 + Math.random() * 180, 7, 0.5, 0.09], [2100 + Math.random() * 400, 9, 0.28, 0.05]] as const) {
      const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = f; bp.Q.value = q;
      const n = ctx.createBufferSource(); n.buffer = this.noise; n.start(t, Math.random() * 1.5, 0.2);
      n.connect(bp).connect(env(g * pk * 2.2, 0.001, dec));
    }
    // 床と台車の「ゴトッ」: 減衰する低い音 2 つ
    for (const [f0, f1, pk, dec] of [[150, 90, 0.9, 0.16], [270, 170, 0.45, 0.1]] as const) {
      const o = ctx.createOscillator(); o.type = 'sine'; o.frequency.setValueAtTime(f0 * (0.95 + Math.random() * 0.1), t); o.frequency.exponentialRampToValueAtTime(f1, t + dec);
      const e = env(g * pk, 0.002, dec); o.connect(e); o.start(t); o.stop(t + dec + 0.05);
    }
  }

  /** 停車・発車の空気の音 (プシュー) */
  air(gain: number, pan: number, long: boolean) {
    const ctx = this.ctx, t = ctx.currentTime, dur = long ? 1.6 : 0.6;
    const env = ctx.createGain();
    env.gain.setValueAtTime(0, t); env.gain.linearRampToValueAtTime(gain * 0.35, t + 0.04);
    env.gain.exponentialRampToValueAtTime(gain * 0.12, t + dur * 0.35); env.gain.exponentialRampToValueAtTime(0.001, t + dur);
    const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 1800;
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.setValueAtTime(7000, t); lp.frequency.exponentialRampToValueAtTime(3500, t + dur);
    const p = ctx.createStereoPanner(); p.pan.value = pan;
    const src = ctx.createBufferSource(); src.buffer = this.noise; src.start(t, Math.random() * 1.2, dur + 0.1);
    src.connect(hp).connect(lp).connect(env).connect(p).connect(this.bus);
  }
}

export interface Listener { x: number; z: number; vx: number; vz: number; /** 視線の向き (xz) */ dx: number; dz: number }

/**
 * 電車の位置から 聞こえ方を決める (ゲーム側の毎フレームの計算)。
 *  - いちばん近い電車を 音の主にして 連続音 (TrainEmit) を出す
 *  - 全部の電車の車軸が 継ぎ目を越えたかを 調べて 打撃 (TrainClick) を出す
 */
export class TrainEars {
  private prev = new Map<number, { head: number; phase: string; v: number }>();
  private emit: TrainEmit = { gain: 0, pan: 0, doppler: 1, v: 0, drive: 'idle', near: 0, squeal: 0, dist: 0 };

  update(rail: Road, trains: Train[], L: Listener, au: TrainAudio, enabled: boolean) {
    if (!enabled) { au.update(null); this.prev.clear(); return; }
    const off = (t: Train) => trainLat(t, t.head - t.dir * TRAIN_LEN / 2);
    let best: { d: number; px: number; pz: number; t: Train } | null = null;
    const alive = new Set<number>();
    const lenR = rail.s[rail.n - 1];
    for (const t of trains) {
      alive.add(t.id);
      const o = off(t), pv = this.prev.get(t.id);
      // 最も近い点: 編成の中心線を 5 m ごとに 調べる
      let bd = Infinity, bx = 0, bz = 0;
      for (let k = 0; k <= TRAIN_LEN; k += 5) {
        const s = t.head - t.dir * k;
        if (s < -20 || s > lenR + 20) continue;
        const f = railFrame(rail, s), x = f.x - f.tz * o, z = f.z + f.tx * o, d = Math.hypot(x - L.x, z - L.z);
        if (d < bd) { bd = d; bx = x; bz = z; }
      }
      if (bd < (best?.d ?? Infinity)) best = { d: bd, px: bx, pz: bz, t };
      // 停止・発車の空気音
      if (pv && bd < 140) {
        const pan = clamp(((bx - L.x) * -L.dz + (bz - L.z) * L.dx) / Math.max(10, bd), -1, 1), g = clamp(1 - bd / 140, 0, 1) ** 1.3;
        if (pv.phase === 'brake' && t.phase === 'dwell') au.air(g, pan, true);
        else if (pv.phase === 'dwell' && t.phase === 'depart') au.air(g * 0.7, pan, false);
      }
      // 継ぎ目: 各車軸の位置 s が 25 m の倍数をまたいだか
      if (pv && t.v > 0.3 && bd < HEAR) {
        for (let c = 0; c < CAR.consists; c++) {
          const sc = t.head - t.dir * (c * CAR.pitch + CAR.pitch / 2 - 0.15);
          for (const sb of [sc + t.dir * CAR.bogie, sc - t.dir * CAR.bogie]) for (const w of [-CAR.wheelbase / 2, CAR.wheelbase / 2]) {
            const s1 = sb + t.dir * w, s0 = s1 - (t.head - pv.head);
            if (Math.floor(s0 / JOINT) === Math.floor(s1 / JOINT)) continue;
            if (s1 < 0 || s1 > lenR) continue;
            const f = railFrame(rail, s1), x = f.x - f.tz * o, z = f.z + f.tx * o, d = Math.hypot(x - L.x, z - L.z);
            const g = clamp(1 / (1 + (d / 14) ** 1.7), 0, 1) * clamp(1 - d / HEAR, 0, 1);
            if (g < 0.01) continue;
            au.click({ gain: g, pan: clamp(((x - L.x) * -L.dz + (z - L.z) * L.dx) / Math.max(6, d), -1, 1), v: t.v });
          }
        }
      }
      this.prev.set(t.id, { head: t.head, phase: t.phase, v: t.v });
    }
    for (const id of [...this.prev.keys()]) if (!alive.has(id)) this.prev.delete(id);

    if (!best || best.d > HEAR) { au.update(null); return; }
    const { d, px, pz, t } = best;
    const e = this.emit;
    const ux = (L.x - px) / Math.max(1, d), uz = (L.z - pz) / Math.max(1, d);      // 電車の点 → 聞き手
    const f = railFrame(rail, t.head), tvx = f.tx * t.dir * t.v, tvz = f.tz * t.dir * t.v;
    const vr = (tvx - L.vx) * ux + (tvz - L.vz) * uz;                                // 近づく速さ (正 = 近づく)
    e.gain = clamp(1 / (1 + (d / 28) ** 1.6), 0, 1) * clamp(1 - d / HEAR, 0, 1) * 1.35;
    e.pan = clamp(((px - L.x) * -L.dz + (pz - L.z) * L.dx) / Math.max(8, d), -1, 1);
    e.doppler = SOUND_V / clamp(SOUND_V - vr, SOUND_V * 0.8, SOUND_V * 1.25);
    e.v = t.v; e.dist = d;
    e.drive = t.phase === 'brake' ? 'regen' : t.v < 0.3 ? 'idle' : t.phase === 'depart' || (t.phase === 'cruise' && t.v < VMAX - 0.3) ? 'power' : 'coast';
    e.near = clamp(1 - (d - 3) / 22, 0, 1);
    e.squeal = t.phase === 'brake' && t.v < 8 && t.v > 0.4 ? clamp(1 - t.v / 8, 0, 1) ** 0.7 : 0;
    au.update(e);
  }
}
