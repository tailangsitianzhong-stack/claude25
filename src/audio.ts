/**
 * サウンド (すべてコードで合成。音声ファイルなし)
 *
 * エンジン (RB26DETT 風 直列6気筒 ツインターボ)
 * - 直6は 1 サイクル (クランク2回転) に等間隔で6回爆発する → 基本周波数 = rpm / 60 × 3
 * - 「排気パルス列 → 排気管の共鳴 (コムフィルタ) → マフラーの高域カット → 飽和」を
 *   クランク角を基準にオフラインで計算し、回転数ごとのループ波形 (AudioBuffer) を作る
 *   (開始時にゆっくり分割して作る。ループ長はクランク整数サイクルなのでつなぎ目なし)
 * - 実行時は回転数に近い 2 つのループを playbackRate で音程合わせして等パワーでクロスフェード。
 *   アクセルを踏んでいる音 (荒く明るい) と戻している音 (こもる) の 2 系統を負荷でミックス
 * - ターボ: 回転と過給で上がる高いホイッスル、アクセルを戻したときのブローオフ「プシュッ」
 * - レブリミッター / 変速時のトルク切れ / アクセルオフのバブリング
 *
 * そのほか: ロードノイズ・風切り音・タイヤのスキール (音程が滑りに追従)・砂利・衝突音・始動音。
 * 車内視点では高域をこもらせる (setView)。
 */
import { mulberry32 } from './textures';
import { TrainAudio } from './train-audio';
import { R33, type SoundSpec } from './cars';

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

const LOOP_SEC = 0.85;

export interface AudioState {
  rpm: number;
  throttle: number;       // ペダル 0..1
  load: number;           // 実際のトルク割合 0..1
  boost: number;          // 過給 0..1
  speed: number;          // 車速 [m/s] (符号付き)
  slip: number;           // タイヤの滑り 0..1
  offroad: number;        // 路外 0/1
  /** タイヤが 路面に 付いている 度合い 0..1 (浮けば 0: ロードノイズ・砂利が 消える) */
  ground?: number;
  /** 車体が 壁・路面を 擦る 速さ [m/s] (0 = 擦っていない) */
  scrape?: number;
  gear: number;
  limiter: boolean;
  shifting: boolean;
}

/** 1サイクル (720°) のクランク角基準でエンジン音のループを合成する */
export function synthLoop(sr: number, rpm: number, load: number, seed: number, snd: SoundSpec = R33.sound): Float32Array<ArrayBuffer> {
  const CYL = snd.cyl;
  const rnd = mulberry32(seed);
  const gauss = () => (rnd() + rnd() + rnd() + rnd() - 2) * 1.7;
  const cycleT = 120 / rpm;
  const cycles = Math.max(2, Math.round(LOOP_SEC / cycleT));
  const L = Math.round(cycles * cycleT * sr);
  const secPerDeg = 1 / (6 * rpm);              // クランク1°にかかる時間
  const degSamples = secPerDeg * sr;

  // --- 励振: 気筒ごとの排気パルス ---
  const exc = new Float32Array(L);
  const cylAmp = Array.from({ length: CYL }, () => 1 + gauss() * 0.035 * snd.rough);       // 気筒ごとの個体差
  const cylOff = Array.from({ length: CYL }, () => gauss() * 0.5 * snd.rough);             // 点火タイミングのばらつき [°]
  const blow = 7 + 5 * (1 - load);                                              // ブローダウンの減衰 [°]
  for (let c = 0; c < cycles; c++) {
    for (let k = 0; k < CYL; k++) {
      const jitter = gauss() * (0.25 + 0.5 * (1 - load)) * snd.rough;                       // サイクルごとの燃焼ばらつき
      const amp = cylAmp[k] * (1 + gauss() * (0.012 + 0.03 * (1 - load)) * snd.rough) * (6 / CYL) ** 0.5;
      const startDeg = c * 720 + (720 / CYL) * k + cylOff[k] + jitter;
      const i0 = Math.floor(startDeg * degSamples);
      const span = Math.ceil(260 * degSamples);
      for (let n = 0; n < span; n++) {
        const dd = (i0 + n) / degSamples - startDeg;                              // 点火からの角度 [°]
        if (dd < 0) continue;
        const attack = 1 - Math.exp(-dd / 1.6);
        const spike = attack * Math.exp(-dd / blow);                              // 鋭い立ち上がり → 急減衰
        const bump = dd < 210 ? Math.sin((Math.PI * dd) / 210) ** 1.5 : 0;         // 排気バルブ全開の間のなだらかな山
        const v = amp * (spike * (0.55 + 0.9 * load) + bump * (0.25 + 0.45 * load));
        exc[(i0 + n) % L] += v;
      }
    }
  }

  // --- 吸気音: 吸気バルブが開く間 (気筒ごとの周期) に流れ込む空気。低めの帯域のうなり (負荷が高いほど大きい) ---
  const intake = new Float32Array(L);
  {
    let lp = 0, lp2 = 0;
    const a = Math.exp(-2 * Math.PI * (450 + rpm * 0.06) / sr);
    for (let i = 0; i < L; i++) {
      const ph = ((i / degSamples) % (720 / CYL)) / (720 / CYL);                   // 気筒1つ分の位相
      const env = Math.sin(Math.PI * clamp(ph * 1.1, 0, 1)) ** 2;
      lp = lp * a + (rnd() * 2 - 1) * (1 - a);
      lp2 = lp2 * a + lp * (1 - a);
      intake[i] = lp2 * 4 * env * (0.05 + 0.9 * load ** 1.5);
    }
  }

  // --- 排気系: 2 周まわして定常状態の 2 周目を取り出す (ループ端でプチッと言わない) ---
  const out = new Float32Array(L);
  const pipeHz = snd.pipeHz;                              // 排気管の1/4波長共鳴 (本数が多いので基本は低め)
  const D1 = Math.max(2, Math.round(sr / pipeHz));
  const D2 = Math.max(2, Math.round(sr / (pipeHz * 2.9)));
  const buf1 = new Float32Array(D1), buf2 = new Float32Array(D2);
  let p1 = 0, p2 = 0, fb1 = 0, fb2 = 0;
  const fcMuf = 750 + rpm * 0.22 + load * 900;      // マフラーの高域カット
  const aM = Math.exp(-2 * Math.PI * fcMuf / sr);
  let m1 = 0, m2 = 0, m3 = 0, dc = 0, dcOut = 0;
  const drive = (0.9 + 2.2 * load) * snd.drive;
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < L; i++) {
      const x = exc[i] * 0.55 + intake[i] * 0.3;
      // 並列の共鳴 (主管 + 副管の倍音)
      const y1 = x + 0.5 * fb1;
      const y2 = x + 0.32 * fb2;
      fb1 = fb1 * 0.35 + buf1[p1] * 0.65; buf1[p1] = y1; p1 = (p1 + 1) % D1;
      fb2 = fb2 * 0.35 + buf2[p2] * 0.65; buf2[p2] = y2; p2 = (p2 + 1) % D2;
      let y = (y1 + 0.6 * y2) * 0.7;
      y = Math.tanh(y * drive) / Math.tanh(drive);   // 排気の圧力波のひずみ (荒さ)
      m1 = m1 * aM + y * (1 - aM); m2 = m2 * aM + m1 * (1 - aM); m3 = m3 * aM + m2 * (1 - aM);
      const lowshelf = m3 + (m1 - m3) * (0.25 + 0.35 * load);       // 3段の高域カット + 少しだけ高域を戻す
      dc += (lowshelf - dc) * 0.002;
      dcOut = lowshelf - dc;
      if (pass === 1) out[i] = dcOut;
    }
  }

  // --- 高音の「咆哮」: 点火周波数の整数倍 (2〜4 倍) の澄んだ成分を 高回転ほど足す (LFA 特有の高音を際立たせる)。ループの長さに合わせて位相を決めるので継ぎ目で鳴らない ---
  if (snd.howl) {
    let r = 0;
    for (let i = 0; i < L; i++) r += out[i] * out[i];
    r = Math.sqrt(r / L);
    const w = snd.howl * Math.min(1, Math.max(0, (rpm - 3000) / 5000)) * (0.35 + 0.65 * load);
    const k0 = CYL * cycles;                          // 点火 1 回転ぶんの周期数 (ループ全体で何周期か)
    for (let i = 0; i < L; i++) {
      const ph = (2 * Math.PI * k0 * i) / L;
      out[i] += r * w * (1.0 * Math.sin(2 * ph) + 0.75 * Math.sin(3 * ph + 0.7) + 0.45 * Math.sin(4 * ph + 1.9));
    }
  }

  // --- 正規化 (回転数・負荷によらず同じ RMS に。音量カーブは実行時に付ける) ---
  let e = 0;
  for (let i = 0; i < L; i++) e += out[i] * out[i];
  const g = 0.15 / Math.sqrt(e / L + 1e-9);
  for (let i = 0; i < L; i++) out[i] = Math.tanh(out[i] * g * 1.2) / 1.2;
  return out;
}

export class EngineAudio {
  constructor(private snd: SoundSpec = R33.sound, private redline = 8000) {}
  ctx?: AudioContext;
  private ready = false;
  master!: GainNode;
  private viewFilter!: BiquadFilterNode;
  private engineBus!: GainNode;
  private sources: { src: AudioBufferSourceNode; gain: GainNode }[] = [];   // [anchor][on/off] の順に並ぶ
  private limGain!: GainNode;
  private turboOsc!: OscillatorNode; private turboGain!: GainNode;
  private spoolGain!: GainNode;
  private noise!: AudioBuffer;
  private windGain!: GainNode; private roadGain!: GainNode; private roadFilter!: BiquadFilterNode;
  private squealGain!: GainNode; private squealFilter!: BiquadFilterNode; private squeal2Filter!: BiquadFilterNode;
  private gravelGain!: GainNode;
  private scrapeGain!: GainNode; private scrapeFilter!: BiquadFilterNode; private grindGain!: GainNode; private grindFilter!: BiquadFilterNode;
  private whineOsc!: OscillatorNode; private whineGain!: GainNode;
  private starterOsc!: OscillatorNode; private starterGain!: GainNode;
  private cabin = true;
  private startTime = 0;
  private started = false;
  private lastThrottle = 0; private lastRpm = 0;
  private bovCooldown = 0;
  private burbleTimer = 0;
  private lastTime = 0;
  private lfo = 0;

  /** ユーザー操作の中で呼ぶ (AudioContext を作る) */
  start() {
    if (this.ctx) { void this.ctx.resume(); return; }
    const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    const ctx = (this.ctx = new AC());
    const sr = ctx.sampleRate;

    // 出力段: ビューフィルタ (車内=こもる / 車外=明るい) → コンプ → マスター
    this.master = ctx.createGain(); this.master.gain.value = 0.9;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14; comp.knee.value = 12; comp.ratio.value = 4; comp.attack.value = 0.005; comp.release.value = 0.2;
    this.viewFilter = ctx.createBiquadFilter(); this.viewFilter.type = 'lowpass'; this.viewFilter.frequency.value = 3600; this.viewFilter.Q.value = 0.5;
    this.viewFilter.connect(comp).connect(this.master).connect(ctx.destination);

    // ノイズ (共用)
    const len = sr * 2;
    this.noise = ctx.createBuffer(1, len, sr);
    const nd = this.noise.getChannelData(0);
    const r = mulberry32(7);
    for (let i = 0; i < len; i++) nd[i] = r() * 2 - 1;
    const noiseSrc = () => { const s = ctx.createBufferSource(); s.buffer = this.noise; s.loop = true; s.start(0, Math.random() * 1.5); return s; };

    this.engineBus = ctx.createGain(); this.engineBus.gain.value = 0;
    this.limGain = ctx.createGain();
    this.engineBus.connect(this.limGain).connect(this.viewFilter);

    // ターボ: 笛 (サイン波) とスプール音 (帯域ノイズ)
    this.turboOsc = ctx.createOscillator(); this.turboOsc.type = 'sine'; this.turboOsc.frequency.value = 3000;
    this.turboGain = ctx.createGain(); this.turboGain.gain.value = 0;
    this.turboOsc.connect(this.turboGain).connect(this.viewFilter); this.turboOsc.start();
    const sp = ctx.createBiquadFilter(); sp.type = 'bandpass'; sp.frequency.value = 2400; sp.Q.value = 0.9;
    this.spoolGain = ctx.createGain(); this.spoolGain.gain.value = 0;
    noiseSrc().connect(sp).connect(this.spoolGain).connect(this.viewFilter);

    // 風・ロードノイズ・砂利
    const wf = ctx.createBiquadFilter(); wf.type = 'bandpass'; wf.frequency.value = 800; wf.Q.value = 0.35;
    this.windGain = ctx.createGain(); this.windGain.gain.value = 0;
    noiseSrc().connect(wf).connect(this.windGain).connect(this.viewFilter);
    this.roadFilter = ctx.createBiquadFilter(); this.roadFilter.type = 'lowpass'; this.roadFilter.frequency.value = 400; this.roadFilter.Q.value = 0.7;
    this.roadGain = ctx.createGain(); this.roadGain.gain.value = 0;
    noiseSrc().connect(this.roadFilter).connect(this.roadGain).connect(this.viewFilter);
    const gf = ctx.createBiquadFilter(); gf.type = 'bandpass'; gf.frequency.value = 1500; gf.Q.value = 0.6;
    const gmod = ctx.createGain(); gmod.gain.value = 0;
    this.gravelGain = ctx.createGain(); this.gravelGain.gain.value = 0;
    noiseSrc().connect(gf).connect(this.gravelGain).connect(this.viewFilter);
    void gmod;
    // 擦れ (P4): 金属が 擦れる 高い ザー + ガリガリ (低めの 帯域を 細かく 揺らす)
    this.scrapeFilter = ctx.createBiquadFilter(); this.scrapeFilter.type = 'bandpass'; this.scrapeFilter.frequency.value = 2600; this.scrapeFilter.Q.value = 1.4;
    this.scrapeGain = ctx.createGain(); this.scrapeGain.gain.value = 0;
    noiseSrc().connect(this.scrapeFilter).connect(this.scrapeGain).connect(this.viewFilter);
    this.grindFilter = ctx.createBiquadFilter(); this.grindFilter.type = 'bandpass'; this.grindFilter.frequency.value = 700; this.grindFilter.Q.value = 2.2;
    this.grindGain = ctx.createGain(); this.grindGain.gain.value = 0;
    noiseSrc().connect(this.grindFilter).connect(this.grindGain).connect(this.viewFilter);

    // タイヤの鳴き: 帯域の狭いノイズ2本 (音程を滑りに合わせて動かす)
    this.squealFilter = ctx.createBiquadFilter(); this.squealFilter.type = 'bandpass'; this.squealFilter.frequency.value = 1000; this.squealFilter.Q.value = 14;
    this.squeal2Filter = ctx.createBiquadFilter(); this.squeal2Filter.type = 'bandpass'; this.squeal2Filter.frequency.value = 1600; this.squeal2Filter.Q.value = 18;
    this.squealGain = ctx.createGain(); this.squealGain.gain.value = 0;
    const sn = noiseSrc();
    sn.connect(this.squealFilter).connect(this.squealGain);
    sn.connect(this.squeal2Filter).connect(this.squealGain);
    this.squealGain.connect(this.viewFilter);

    // ギアのうなり (走行中、速度に比例した高い単音。ごく小さく)
    this.whineOsc = ctx.createOscillator(); this.whineOsc.type = 'triangle'; this.whineOsc.frequency.value = 400;
    this.whineGain = ctx.createGain(); this.whineGain.gain.value = 0;
    this.whineOsc.connect(this.whineGain).connect(this.viewFilter); this.whineOsc.start();

    // セルモーター
    this.starterOsc = ctx.createOscillator(); this.starterOsc.type = 'sawtooth'; this.starterOsc.frequency.value = 90;
    const stf = ctx.createBiquadFilter(); stf.type = 'lowpass'; stf.frequency.value = 900;
    this.starterGain = ctx.createGain(); this.starterGain.gain.value = 0;
    this.starterOsc.connect(stf).connect(this.starterGain).connect(this.viewFilter); this.starterOsc.start();

    this.startTime = ctx.currentTime;
    this.started = false;
    this.ensureLoops(this.snd, () => { this.attachLoops(); this.startTime = ctx.currentTime; });
  }

  // ---------- エンジンのループ波形 (車ごと) ----------
  /** 作り終えたループ波形 (車の音の設定ごと)。車を差し替えるとき 作り直さずに つなぎ替える */
  private loopCache = new Map<SoundSpec, AudioBuffer[]>();
  private loopWaiters = new Map<SoundSpec, (() => void)[]>();

  /** ループ波形を 1 本ずつ (フレームをまたいで) 作る。作り終えたら done を呼ぶ。すでにあれば すぐ呼ぶ */
  private ensureLoops(snd: SoundSpec, done?: () => void) {
    if (this.loopCache.has(snd)) { done?.(); return; }
    const waiters = this.loopWaiters.get(snd);
    if (waiters) { if (done) waiters.push(done); return; }     // 作っている最中
    const ctx = this.ctx;
    if (!ctx) return;
    this.loopWaiters.set(snd, done ? [done] : []);
    const sr = ctx.sampleRate;
    const jobs: { rpm: number; load: number }[] = [];
    for (const rpm of snd.anchors) for (const load of [1, 0]) jobs.push({ rpm, load });
    const bufs: AudioBuffer[] = [];
    let i = 0;
    const step = () => {
      const j = jobs[i];
      const data = synthLoop(sr, j.rpm, j.load, 1000 + i * 17, snd);
      const buf = ctx.createBuffer(1, data.length, sr);
      buf.copyToChannel(data, 0);
      bufs.push(buf);
      i++;
      if (i < jobs.length) setTimeout(step, 0);
      else { this.loopCache.set(snd, bufs); const w = this.loopWaiters.get(snd) ?? []; this.loopWaiters.delete(snd); w.forEach((f) => f()); }
    };
    setTimeout(step, 0);
  }

  /** いまの車のループを 鳴らし始める (出力 = エンジンバス) */
  private attachLoops() {
    const ctx = this.ctx, bufs = this.loopCache.get(this.snd);
    if (!ctx || !bufs) return;
    for (const o of this.sources) { try { o.src.stop(); o.src.disconnect(); o.gain.disconnect(); } catch { /* 止まっている */ } }
    this.sources = bufs.map((buf) => {
      const src = ctx.createBufferSource(); src.buffer = buf; src.loop = true;
      const gain = ctx.createGain(); gain.gain.value = 0;
      src.connect(gain).connect(this.engineBus);
      src.start();
      return { src, gain };
    });
    this.ready = true;
  }

  /**
   * 車の差し替え: 音の設定とレッドラインを替える。ループがあれば すぐ、なければ 作り終えるまで (ごく短く) エンジン音だけ止める。
   * すでに かかっているので 始動はやり直さない。AudioContext がまだなければ (最初の再生前) 設定を覚えるだけ
   */
  setSpec(snd: SoundSpec, redline: number) {
    if (snd === this.snd) return;
    this.snd = snd; this.redline = redline;
    if (!this.ctx) return;
    this.ready = false;
    for (const o of this.sources) { try { o.src.stop(); o.src.disconnect(); o.gain.disconnect(); } catch { /* 止まっている */ } }
    this.sources = [];
    this.ensureLoops(snd, () => { if (this.snd === snd) this.attachLoops(); });
  }

  /** (メニューを開いている間に) 他の車のループを 先に作っておく */
  prewarm(snd: SoundSpec) { this.ensureLoops(snd); }
  /** この車のループを もう作ってあるか (AudioContext がなければ 作れないので true 扱い = 待たない) */
  hasLoops(snd: SoundSpec) { return !this.ctx || this.loopCache.has(snd); }

  suspend() { void this.ctx?.suspend(); }
  resume() { void this.ctx?.resume(); }

  /** 車内視点ではこもらせる */
  // ---------- 電車の走行音 (train-audio.ts) ----------
  private trainAu?: TrainAudio;
  trains(): TrainAudio | null {
    if (!this.ctx || !this.viewFilter) return null;
    return (this.trainAu ??= new TrainAudio(this.ctx, this.viewFilter, this.noise));
  }

  // ---------- 踏切の警報音 (電子音の「カン、カン」: 0.42 秒ごとに 短く減衰する音) ----------
  private bellGain?: GainNode;
  private bellNext = 0;
  /** level: 0〜1 (いちばん近い 鳴っている踏切の距離から)。毎フレーム呼ぶ */
  bell(level: number) {
    const ctx = this.ctx;
    if (!ctx || !this.viewFilter) return;
    if (!this.bellGain) { this.bellGain = ctx.createGain(); this.bellGain.gain.value = 0; this.bellGain.connect(this.viewFilter); }
    const now = ctx.currentTime;
    this.bellGain.gain.setTargetAtTime(Math.max(0, Math.min(1, level)) * 0.32, now, 0.08);
    if (level <= 0.002) { this.bellNext = 0; return; }
    if (this.bellNext < now) this.bellNext = now + 0.03;
    while (this.bellNext < now + 0.2) { this.strike(this.bellNext); this.bellNext += 0.42; }
  }
  private strike(t: number) {
    const ctx = this.ctx!;
    const env = ctx.createGain();
    env.gain.setValueAtTime(0, t);
    env.gain.linearRampToValueAtTime(1, t + 0.004);
    env.gain.exponentialRampToValueAtTime(0.25, t + 0.09);
    env.gain.exponentialRampToValueAtTime(0.001, t + 0.38);
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 3200;
    env.connect(lp).connect(this.bellGain!);
    for (const [f, type, g] of [[748, 'square', 0.5], [1496, 'triangle', 0.35], [2244, 'sine', 0.15]] as const) {
      const o = ctx.createOscillator(); o.type = type; o.frequency.value = f;
      const og = ctx.createGain(); og.gain.value = g;
      o.connect(og).connect(env); o.start(t); o.stop(t + 0.4);
    }
  }

  setView(cockpit: boolean) {
    this.cabin = cockpit;
    if (!this.ctx) return;
    this.viewFilter.frequency.setTargetAtTime(cockpit ? 3600 : 9500, this.ctx.currentTime, 0.08);
  }

  /** 始動 (セルが回って、かかる) */
  ignite() {
    if (!this.ctx) return;
    this.started = false;
    this.startTime = this.ctx.currentTime;
  }

  /**
   * リトラクタブルライトの モーター音。starts = 動き出す時刻 (今からの秒) の並び (ウィンクは 2 回)。
   * 小さなモーターの うなり (のこぎり波 → 帯域) + ギアの こすれ (ノイズ) + 止まるときの コトッ
   */
  popupMotor(starts: number[], dur = 0.55) {
    const ctx = this.ctx;
    if (!ctx || !this.ready) return;
    const lvl = this.cabin ? 0.05 : 0.08;
    for (const st of starts) {
      const t = ctx.currentTime + st;
      const o = ctx.createOscillator(); o.type = 'sawtooth';
      o.frequency.setValueAtTime(150, t); o.frequency.linearRampToValueAtTime(215, t + 0.12); o.frequency.linearRampToValueAtTime(190, t + dur);
      const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 850; f.Q.value = 1.4;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(lvl, t + 0.04); g.gain.setValueAtTime(lvl, t + dur - 0.06); g.gain.linearRampToValueAtTime(0.0001, t + dur);
      o.connect(f).connect(g).connect(this.viewFilter); o.start(t); o.stop(t + dur + 0.02);
      this.burst(t, 3200, 1.5, lvl * 0.25, dur, 'bandpass');
      this.burst(t + dur, 1800, 2.5, lvl * 1.6, 0.06);
    }
  }

  /** 衝突音。strength 0..1 */
  impact(strength: number) {
    const ctx = this.ctx;
    if (!ctx || !this.ready) return;
    const t = ctx.currentTime;
    const s = ctx.createBufferSource(); s.buffer = this.noise;
    const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 500 + 1800 * strength;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.5 * strength + 0.08, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.28 + 0.3 * strength);
    s.connect(f).connect(g).connect(this.viewFilter);
    s.start(t, Math.random()); s.stop(t + 0.7);
    const o = ctx.createOscillator(); o.type = 'sine'; o.frequency.setValueAtTime(110, t); o.frequency.exponentialRampToValueAtTime(42, t + 0.25);
    const og = ctx.createGain(); og.gain.setValueAtTime(0.55 * strength + 0.1, t); og.gain.exponentialRampToValueAtTime(0.001, t + 0.3);
    o.connect(og).connect(this.viewFilter); o.start(t); o.stop(t + 0.35);
  }

  /**
   * 着地・底づき (P4)。v = 上下の 速さ [m/s]。ドスン (低い サイン 2 本 + こもった ノイズ)、強いと サスペンションの ガツン (短い 中域) も。
   * 衝突音 (impact) より 低く 柔らかい
   */
  land(v: number) {
    const ctx = this.ctx;
    if (!ctx || !this.ready) return;
    const t = ctx.currentTime, s = clamp((v - 0.8) / 5, 0, 1);
    if (s <= 0) return;
    for (const [f0, f1, a] of [[85, 38, 0.5], [55, 30, 0.35]] as const) {
      const o = ctx.createOscillator(); o.type = 'sine'; o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(f1, t + 0.22);
      const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(a * s + 0.04, t + 0.008); g.gain.exponentialRampToValueAtTime(0.001, t + 0.32);
      o.connect(g).connect(this.viewFilter); o.start(t); o.stop(t + 0.36);
    }
    this.burst(t, 320, 0.7, 0.22 * s + 0.03, 0.18, 'lowpass');
    if (s > 0.45) this.burst(t + 0.01, 1300, 3, 0.12 * s, 0.07);            // 底づきの ガツン
  }

  private burst(t: number, freq: number, q: number, amp: number, dur: number, type: BiquadFilterType = 'bandpass') {
    const ctx = this.ctx!;
    const s = ctx.createBufferSource(); s.buffer = this.noise;
    const f = ctx.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(amp, t + 0.004); g.gain.exponentialRampToValueAtTime(0.0005, t + dur);
    s.connect(f).connect(g).connect(this.viewFilter);
    s.start(t, Math.random() * 1.5); s.stop(t + dur + 0.05);
  }

  update(st: AudioState) {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running') return;
    const t = ctx.currentTime;
    const dt = this.lastTime ? clamp(t - this.lastTime, 0.001, 0.1) : 0.016;
    this.lastTime = t;
    const spd = Math.abs(st.speed);
    const TC = 0.03;                                  // パラメータ平滑化の時定数

    // ---- エンジン ----
    let rpm = st.rpm;
    let engineVol = 1;
    const since = t - this.startTime;
    if (!this.started) {
      // 始動: セルが回る (低い回転でぎこちなく) → 初爆でかかる
      if (this.ready && since < 1.15) {
        const crank = 240 + Math.sin(since * 38) * 55 + (since / 1.15) * 120;
        rpm = crank; engineVol = 0.45 + 0.4 * (since / 1.15);
        this.starterGain.gain.setTargetAtTime(since < 1.0 ? 0.035 : 0, t, 0.05);
        this.starterOsc.frequency.setTargetAtTime(70 + since * 90, t, 0.05);
      } else if (this.ready) {
        this.started = true;
        rpm = 1500; // 初爆で一瞬ふける
        this.starterGain.gain.setTargetAtTime(0, t, 0.05);
      } else engineVol = 0;
    }
    if (this.started && since < 1.6) rpm = Math.max(rpm, 800 + 900 * Math.exp(-(since - 1.15) * 3.5));

    if (this.ready) {
      const ANCHORS = this.snd.anchors;
      // 回転数から隣り合う2つのアンカーを選ぶ (対数軸で等パワークロスフェード)
      const r = clamp(rpm, ANCHORS[0] * 0.25, ANCHORS[ANCHORS.length - 1] * 1.25);
      let k = 0;
      while (k < ANCHORS.length - 2 && r > ANCHORS[k + 1]) k++;
      const tt = clamp((Math.log(r) - Math.log(ANCHORS[k])) / (Math.log(ANCHORS[k + 1]) - Math.log(ANCHORS[k])), 0, 1);
      const wA = Math.cos(tt * Math.PI / 2), wB = Math.sin(tt * Math.PI / 2);
      const on = Math.sqrt(clamp(st.load * 1.25 + (st.throttle > 0.1 ? 0.15 : 0), 0, 1)), off = Math.sqrt(1 - on * on);
      // 回転が高いほど耳に届きやすい (A特性ぎみ) / アクセルオフは小さく
      const vol = (0.55 + 0.45 * clamp(rpm / (this.redline * 0.875), 0, 1)) * engineVol;
      for (let a = 0; a < ANCHORS.length; a++) {
        const w = a === k ? wA : a === k + 1 ? wB : 0;
        for (let l = 0; l < 2; l++) {
          const s = this.sources[a * 2 + l];
          if (!s) continue;
          const lw = l === 0 ? on : off * 0.6;
          s.gain.gain.setTargetAtTime(w * lw * vol, t, TC);
          if (w > 0) s.src.playbackRate.setTargetAtTime(r / ANCHORS[a], t, 0.02);
        }
      }
      this.engineBus.gain.setTargetAtTime(0.9, t, 0.05);

      // レブリミッター / 変速のトルク切れ: 音を小刻みに切る
      this.lfo += dt * 15;
      const chop = st.limiter ? (Math.sin(this.lfo * 2 * Math.PI) > 0 ? 1 : 0.25) : st.shifting ? 0.55 : 1;
      this.limGain.gain.setTargetAtTime(chop, t, 0.008);
    }

    // ---- ターボ ----
    const boost = this.started && this.snd.turbo ? st.boost : 0;
    this.turboOsc.frequency.setTargetAtTime(2600 + 4600 * boost + rpm * 0.15, t, 0.06);
    this.turboGain.gain.setTargetAtTime(0.012 * boost ** 1.4 * (st.throttle > 0.1 ? 1 : 0.5), t, 0.08);
    this.spoolGain.gain.setTargetAtTime(0.05 * boost ** 1.5 * clamp(rpm / 4500, 0.3, 1), t, 0.08);

    // ブローオフバルブ: 過給中にアクセルを急に戻すと「プシュッ」
    this.bovCooldown -= dt;
    if (this.lastThrottle > 0.55 && st.throttle < 0.2 && this.lastBoost > 0.35 && this.bovCooldown <= 0 && this.started) {
      this.burst(t, 4200, 1.1, 0.085 * this.lastBoost, 0.42);
      this.burst(t, 1400, 0.7, 0.04 * this.lastBoost, 0.3);
      this.bovCooldown = 0.8;
      // アクセルオフ直後に回転が高いとき: 後燃えのパンパン
      if (rpm > 3800 && st.speed > 5) this.burbleTimer = 0.6 + Math.random() * 0.4;
    }
    // 自然吸気: 高回転からアクセルを戻すと 後燃えの「パパン」(ブローオフはなし)
    if (!this.snd.turbo && this.lastThrottle > 0.7 && st.throttle < 0.2 && this.lastRpm > this.redline * 0.55 && this.bovCooldown <= 0 && this.started && st.speed > 5) {
      this.burbleTimer = 0.5 + Math.random() * 0.5; this.bovCooldown = 0.8;
    }
    if (this.burbleTimer > 0) {
      this.burbleTimer -= dt;
      if (Math.random() < dt * 14 && st.throttle < 0.1 && this.started) this.burst(t, 420 + Math.random() * 380, 0.9, 0.07 + Math.random() * 0.07, 0.07 + Math.random() * 0.05, 'lowpass');
    }
    this.lastThrottle = st.throttle; this.lastBoost = st.boost; this.lastRpm = rpm;

    // ---- 走行音 ----
    const v = clamp(spd / 60, 0, 1.4);
    this.windGain.gain.setTargetAtTime(Math.min(0.3, v ** 2 * 0.2 + v * 0.01), t, 0.1);
    const gr = clamp(st.ground ?? 1, 0, 1);
    this.roadGain.gain.setTargetAtTime(Math.min(0.2, v * 0.1 + v ** 2 * 0.06) * (st.offroad ? 0.5 : 1) * gr, t, gr < 0.5 ? 0.03 : 0.1);
    this.roadFilter.frequency.setTargetAtTime(220 + spd * 9, t, 0.15);
    this.gravelGain.gain.setTargetAtTime(st.offroad ? Math.min(0.18, spd * 0.012) * gr : 0, t, 0.1);
    // 擦れ: 速いほど 大きく 高く。ガリガリは 不規則に 揺らす
    const sc = st.scrape ?? 0, sk = clamp((sc - 1) / 20, 0, 1);
    const jit = 0.6 + 0.4 * Math.random();
    this.scrapeGain.gain.setTargetAtTime(sk > 0 ? (0.05 + 0.16 * sk) * jit : 0, t, sk > 0 ? 0.015 : 0.06);
    this.scrapeFilter.frequency.setTargetAtTime(1800 + 2600 * sk + 600 * Math.random(), t, 0.02);
    this.grindGain.gain.setTargetAtTime(sk > 0 ? (0.08 + 0.2 * sk) * (0.3 + 0.7 * Math.random()) : 0, t, sk > 0 ? 0.01 : 0.06);
    this.grindFilter.frequency.setTargetAtTime(420 + 500 * sk + 300 * Math.random(), t, 0.02);
    this.whineOsc.frequency.setTargetAtTime(Math.max(60, spd * 28 * (st.gear > 0 ? 1 : 0.6)), t, 0.1);
    this.whineGain.gain.setTargetAtTime(spd > 3 ? 0.004 + 0.003 * clamp(st.load, 0, 1) : 0, t, 0.1);

    // ---- タイヤの鳴き: 滑りが強いほど高く・大きく。ゆらぎ(スティックスリップ)付き ----
    const sq = Math.max(0, st.slip - 0.08) * clamp(spd / 8, 0, 1);
    const wob = 1 + Math.sin(t * 38) * 0.06 + Math.sin(t * 17.3) * 0.05;
    this.squealGain.gain.setTargetAtTime(Math.min(0.2, sq * 0.26) * wob, t, 0.04);
    const sf = 760 + 520 * clamp(st.slip, 0, 1) + spd * 4;
    this.squealFilter.frequency.setTargetAtTime(sf, t, 0.05);
    this.squeal2Filter.frequency.setTargetAtTime(sf * 1.55, t, 0.05);
  }

  private lastBoost = 0;
}
