export class EngineAudio {
  private ctx?: AudioContext;
  private osc1!: OscillatorNode; private osc2!: OscillatorNode;
  private filter!: BiquadFilterNode;
  private engGain!: GainNode; private windGain!: GainNode; private squealGain!: GainNode; private master!: GainNode;

  start() {
    if (this.ctx) { void this.ctx.resume(); return; }
    const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    const ctx = (this.ctx = new AC());
    this.master = ctx.createGain(); this.master.gain.value = 0.5; this.master.connect(ctx.destination);

    this.osc1 = ctx.createOscillator(); this.osc1.type = 'sawtooth';
    this.osc2 = ctx.createOscillator(); this.osc2.type = 'square';
    this.filter = ctx.createBiquadFilter(); this.filter.type = 'lowpass'; this.filter.Q.value = 2;
    this.engGain = ctx.createGain(); this.engGain.gain.value = 0;
    const g2 = ctx.createGain(); g2.gain.value = 0.35;
    this.osc1.connect(this.filter); this.osc2.connect(g2).connect(this.filter);
    this.filter.connect(this.engGain).connect(this.master);
    this.osc1.start(); this.osc2.start();

    const len = ctx.sampleRate * 2;
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    const noise = () => { const s = ctx.createBufferSource(); s.buffer = buf; s.loop = true; s.start(); return s; };

    const wf = ctx.createBiquadFilter(); wf.type = 'bandpass'; wf.frequency.value = 900; wf.Q.value = 0.4;
    this.windGain = ctx.createGain(); this.windGain.gain.value = 0;
    noise().connect(wf).connect(this.windGain).connect(this.master);

    const sf = ctx.createBiquadFilter(); sf.type = 'bandpass'; sf.frequency.value = 1700; sf.Q.value = 7;
    this.squealGain = ctx.createGain(); this.squealGain.gain.value = 0;
    noise().connect(sf).connect(this.squealGain).connect(this.master);
  }

  suspend() { void this.ctx?.suspend(); }
  resume() { void this.ctx?.resume(); }

  update(rpm: number, throttle: number, speed: number, slip: number, offroad: number) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const f = (rpm / 60) * 2;
    this.osc1.frequency.setTargetAtTime(f, t, 0.04);
    this.osc2.frequency.setTargetAtTime(f * 2.005, t, 0.04);
    this.filter.frequency.setTargetAtTime(350 + rpm * 0.28 + throttle * 1100, t, 0.06);
    this.engGain.gain.setTargetAtTime(0.1 + 0.16 * throttle + Math.min(rpm, 7000) / 7000 * 0.05, t, 0.05);
    this.windGain.gain.setTargetAtTime(Math.min(0.28, (Math.abs(speed) / 60) ** 1.5 * 0.3 + offroad * 0.05), t, 0.1);
    this.squealGain.gain.setTargetAtTime(Math.max(0, slip - 0.25) * 0.28 * Math.min(1, Math.abs(speed) / 8), t, 0.05);
  }
}
