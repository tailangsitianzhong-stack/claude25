const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
/** 符号を保ったべき乗 (中央付近を細かく、端を大きく) */
const expo = (v: number, p: number) => Math.sign(v) * Math.abs(v) ** p;

export class Input {
  throttle = 0; brake = 0; steer = 0; handbrake = 0; kick = 0;
  lookYaw = 0; lookPitch = 0;
  /** 車外視点の 距離の 倍率 (ホイール / ピンチ) */
  zoom = 1;
  resetRequested = false;
  pauseRequested = false;
  viewRequested = false;
  modeRequested = false;
  /** 目 (リトラクタブルヘッドライト) の開閉 (L キー / 目ボタン) */
  eyesRequested = false;
  /** 目のボタン / L の 長押し (0.4 秒) = ウィンク */
  winkRequested = false;
  private eyesHold: { timer: number; fired: boolean } | null = null;

  private keys = new Set<string>();
  private padL = false; private padR = false;
  private padKick = false;
  private padGas = false; private padBrake = false; private padHb = false;
  private wheelRot = 0; private wheelActive = false; private wheelLast = 0;
  private readonly wheelMax = 2.0;      // 画面のハンドルがフルロックまで回る角度 [rad] (約115°)
  private lookActive = false; private lookX = 0; private lookY = 0;
  private kbSteer = 0;
  private padSteer = 0;
  private padPrev: boolean[] = [];
  /** パッドが接続されている (操作したら true) */
  padActive = false;
  private padLooking = false;
  private wheelEl: HTMLElement;
  private down = new Set<number>();
  private holds = new Map<string, { el: HTMLElement; set: (v: boolean) => void; pid: number }>();

  constructor(canvas: HTMLElement) {
    addEventListener('keydown', (e) => {
      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', ' '].includes(e.key)) e.preventDefault();
      this.keys.add(e.code);
      if (e.code === 'KeyR') this.resetRequested = true;
      if (e.code === 'KeyB') this.resetLook();
      if ((e.code === 'KeyC' || e.code === 'KeyV') && !e.repeat) this.viewRequested = true;
      if (e.code === 'KeyM' && !e.repeat) this.modeRequested = true;
      if (e.code === 'KeyL' && !e.repeat) this.eyesPress();
      if (e.code === 'Escape' || e.code === 'KeyP') this.pauseRequested = true;
    });
    addEventListener('keyup', (e) => { this.keys.delete(e.code); if (e.code === 'KeyL') this.eyesRelease(); });
    addEventListener('blur', () => this.releaseAll(true));
    // 離しの取りこぼし対策: 画面が隠れた・ページを離れた・長押しメニューが出た・システムジェスチャで中断したら、全部の入力を離す
    document.addEventListener('visibilitychange', () => { if (document.hidden) this.releaseAll(true); });
    addEventListener('pagehide', () => this.releaseAll(true));
    addEventListener('contextmenu', () => this.releaseAll(false));
    // いま画面に触れている指 (ポインタ) の台帳。ボタンを押している指がここから消えたら、押下は終わったものとして扱う
    const down = this.down;
    addEventListener('pointerdown', (e) => { down.add(e.pointerId); }, true);
    const up = (e: PointerEvent) => { down.delete(e.pointerId); };
    addEventListener('pointerup', up, true); addEventListener('pointercancel', up, true);
    addEventListener('touchend', (e) => { if (e.touches.length === 0) { down.clear(); this.releaseAll(false); } }, true);
    addEventListener('touchcancel', () => { down.clear(); this.releaseAll(false); }, true);

    // 見回し (キャンバスをドラッグ。ぐるっと 一周でき、離しても そのまま。ホイール / 2 本指で 車外の 距離。ダブルクリック / B で 正面へ)
    const ptrs = new Map<number, { x: number; y: number }>();
    let pinch = 0;
    const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
    canvas.addEventListener('pointerdown', (e) => {
      ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
      canvas.setPointerCapture(e.pointerId);
      if (ptrs.size === 1) { this.lookActive = true; this.lookX = e.clientX; this.lookY = e.clientY; }
      else { this.lookActive = false; const [a, b] = [...ptrs.values()]; pinch = Math.hypot(a.x - b.x, a.y - b.y); }
    });
    canvas.addEventListener('pointermove', (e) => {
      const p = ptrs.get(e.pointerId); if (!p) return;
      p.x = e.clientX; p.y = e.clientY;
      if (ptrs.size >= 2) {
        const [a, b] = [...ptrs.values()]; const d = Math.hypot(a.x - b.x, a.y - b.y);
        if (pinch > 0 && d > 0) this.zoom = clamp(this.zoom * pinch / d, 0.5, 2.5);
        pinch = d; return;
      }
      if (!this.lookActive) return;
      this.lookYaw = wrap(this.lookYaw - (e.clientX - this.lookX) * 0.006);
      this.lookPitch = clamp(this.lookPitch - (e.clientY - this.lookY) * 0.006, -0.9, 1.2);
      this.lookX = e.clientX; this.lookY = e.clientY;
    });
    const endLook = (e: PointerEvent) => {
      ptrs.delete(e.pointerId); this.lookActive = false; pinch = 0;
      if (ptrs.size === 1) { const [r] = [...ptrs.values()]; this.lookActive = true; this.lookX = r.x; this.lookY = r.y; }
    };
    canvas.addEventListener('pointerup', endLook);
    canvas.addEventListener('pointercancel', endLook);
    canvas.addEventListener('dblclick', () => this.resetLook());
    canvas.addEventListener('wheel', (e) => { e.preventDefault(); this.zoom = clamp(this.zoom * Math.exp(e.deltaY * 0.0012), 0.5, 2.5); }, { passive: false });

    // タッチUI
    this.wheelEl = document.getElementById('wheelsvg') as HTMLElement;
    const wheel = document.getElementById('wheel')!;
    const ang = (e: PointerEvent) => {
      const r = wheel.getBoundingClientRect();
      return Math.atan2(e.clientX - (r.left + r.width / 2), -(e.clientY - (r.top + r.height / 2)));
    };
    wheel.addEventListener('pointerdown', (e) => { this.wheelActive = true; this.wheelLast = ang(e); wheel.setPointerCapture(e.pointerId); e.preventDefault(); });
    wheel.addEventListener('pointermove', (e) => {
      if (!this.wheelActive) return;
      const a = ang(e);
      let d = a - this.wheelLast;
      if (d > Math.PI) d -= 2 * Math.PI; else if (d < -Math.PI) d += 2 * Math.PI;
      this.wheelLast = a;
      this.wheelRot = clamp(this.wheelRot + d, -this.wheelMax, this.wheelMax);
    });
    const endWheel = () => { this.wheelActive = false; };
    wheel.addEventListener('pointerup', endWheel); wheel.addEventListener('pointercancel', endWheel);

    const hold = (id: string, set: (v: boolean) => void) => {
      const el = document.getElementById(id)!;
      const on = (e: PointerEvent) => { set(true); el.classList.add('on'); this.holds.set(id, { el, set, pid: e.pointerId }); try { el.setPointerCapture(e.pointerId); } catch { /* 取れなくても 台帳で見張る */ } e.preventDefault(); };
      const off = () => { set(false); el.classList.remove('on'); this.holds.delete(id); };
      el.addEventListener('pointerdown', on);
      el.addEventListener('pointerup', off); el.addEventListener('pointercancel', off); el.addEventListener('lostpointercapture', off);
    };
    hold('steerL', (v) => (this.padL = v));
    hold('steerR', (v) => (this.padR = v));
    hold('kick', (v) => (this.padKick = v));
    hold('gas', (v) => (this.padGas = v));
    hold('brake', (v) => (this.padBrake = v));
    hold('hb', (v) => (this.padHb = v));
    document.getElementById('reset')!.addEventListener('click', () => (this.resetRequested = true));
    document.getElementById('pause')!.addEventListener('click', () => (this.pauseRequested = true));
    document.getElementById('view')!.addEventListener('click', () => (this.viewRequested = true));
    const eyes = document.getElementById('eyes');
    eyes?.addEventListener('pointerdown', (e) => { e.preventDefault(); eyes.setPointerCapture(e.pointerId); this.eyesPress(); });
    eyes?.addEventListener('pointerup', () => this.eyesRelease());
    eyes?.addEventListener('pointercancel', () => this.eyesRelease(true));
  }

  /** 目: 押して すぐ離せば 開閉、0.4 秒 押し続ければ ウィンク */
  private eyesPress() {
    if (this.eyesHold) return;
    const h = { timer: 0, fired: false };
    h.timer = window.setTimeout(() => { h.fired = true; this.winkRequested = true; }, 400);
    this.eyesHold = h;
  }
  private eyesRelease(cancel = false) {
    const h = this.eyesHold;
    if (!h) return;
    clearTimeout(h.timer);
    if (!h.fired && !cancel) this.eyesRequested = true;
    this.eyesHold = null;
  }

  /**
   * @param dt      経過時間 [s]
   * @param speed   車速 [km/h] (ハンドル操作を速度に合わせて変えるため)
   */
  update(dt: number, speed = 0) {
    // 見張り: ボタンを押している指が もう画面になければ (離しのイベントが届かなかった) 押下を終える。要素が消えた/隠れた場合も同じ
    for (const [id, h] of [...this.holds]) {
      if (!this.down.has(h.pid) || !h.el.isConnected || h.el.offsetParent === null) { h.set(false); h.el.classList.remove('on'); this.holds.delete(id); }
    }
    const k = (c: string) => this.keys.has(c);
    const pad = this.readPad();
    const spd = clamp(speed / 150, 0, 1);       // 0 (停止) .. 1 (150km/h以上)

    // ---- ペダル ----
    const gas = k('KeyW') || k('ArrowUp') || this.padGas;
    const brk = k('KeyS') || k('ArrowDown') || this.padBrake;
    const gasT = Math.max(gas ? 1 : 0, pad ? pad.gas : 0);
    const brkT = Math.max(brk ? 1 : 0, pad ? pad.brake : 0);
    // キー: 踏み込みは少し遅れて (ガバッと開けない) 戻しは速く。アナログ入力はそのまま
    this.throttle = pad && pad.gas > 0 && !gas ? pad.gas : this.approach(this.throttle, gasT, dt * (gas ? 3.2 : 8));
    this.brake = pad && pad.brake > 0 && !brk ? pad.brake : this.approach(this.brake, brkT, dt * (brk ? 5 : 10));
    this.handbrake = k('Space') || this.padHb || (pad && pad.hb) ? 1 : 0;
    this.kick = k('ShiftLeft') || k('ShiftRight') || k('KeyK') || this.padKick || (pad && pad.kick) ? 1 : 0;

    // ---- キーボードのハンドル ----
    // 実車のハンドルを回す手つきを真似る: 高速ほどゆっくり切り足し、離すと速く戻る (セルフアライニング)。
    // タップなら小舵角、押し続ければフルロックまで。逆方向へは一気に切り返せる
    const dir = (k('KeyD') || k('ArrowRight') || this.padR ? 1 : 0) - (k('KeyA') || k('ArrowLeft') || this.padL ? 1 : 0);
    const build = lerp(2.6, 0.9, spd ** 0.6);            // 切り足し速度 [/s]
    // 戻り速度 [/s]: 離したらすぐ直進に戻す。遅いと「離したあともしばらく曲がり続ける」ので、
    // ちょん押しで余計に曲がってしまう (舵角の積分ぶんだけ向きが変わる)。小舵角ほど素早く戻す
    const back = lerp(8, 11, spd) * (1 + 1.2 * (1 - Math.min(1, Math.abs(this.kbSteer) * 1.6)));
    if (dir === 0) this.kbSteer = this.approach(this.kbSteer, 0, dt * back);
    else if (this.kbSteer * dir < 0) this.kbSteer = this.approach(this.kbSteer, 0, dt * (back + build) * 1.4);   // 切り返し
    else this.kbSteer = this.approach(this.kbSteer, dir, dt * build);

    // ---- タッチのハンドル: 指を離すとまっすぐに戻る (速いほど勢いよく) ----
    if (!this.wheelActive) this.wheelRot = this.approach(this.wheelRot, 0, dt * lerp(5.5, 9.0, spd));
    this.wheelEl.style.transform = `rotate(${this.wheelRot}rad)`;
    const touchSteer = expo(this.wheelRot / this.wheelMax, 1.35);

    // ---- ゲームパッド: スティックはアナログ。速度が上がるほど遊びを大きく・鈍くする ----
    if (pad) {
      const dz = lerp(0.07, 0.12, spd);
      const raw = Math.abs(pad.steer) < dz ? 0 : Math.sign(pad.steer) * (Math.abs(pad.steer) - dz) / (1 - dz);
      const target = expo(raw, lerp(1.5, 1.9, spd));
      this.padSteer = this.approach(this.padSteer, target, dt * (Math.abs(target) > Math.abs(this.padSteer) ? lerp(7, 3.2, spd) : lerp(9, 12, spd)));
    } else this.padSteer = 0;

    // 同時入力は大きい方を採用 (足し算だと切りすぎる)
    const parts = [this.kbSteer, touchSteer, this.padSteer];
    this.steer = clamp(parts.reduce((m, v) => (Math.abs(v) > Math.abs(m) ? v : m), 0), -1, 1);

  }

  /** 見回しを 正面へ (距離も 元に) */
  resetLook() { this.lookYaw = 0; this.lookPitch = 0; this.zoom = 1; }

  /** 全部の入力を離す (画面が隠れた・中断されたとき)。keys = キーボードの押下も消す */
  releaseAll(keys: boolean) {
    for (const h of this.holds.values()) { h.set(false); h.el.classList.remove('on'); }
    this.holds.clear();
    this.eyesRelease(true);
    this.wheelActive = false; this.lookActive = false;
    if (keys) this.keys.clear();
  }

  /** 標準マッピングのゲームパッド (左スティック=ハンドル、RT=アクセル、LT=ブレーキ、A=サイド、Y=視点、X=復帰、Start=メニュー) */
  private readPad() {
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    const gp = Array.from(pads).find((g) => g && g.connected && g.mapping === 'standard');
    if (!gp) { this.padActive = false; return null; }
    const b = (i: number) => !!gp.buttons[i]?.pressed;
    const edge = (i: number, fn: () => void) => { const on = b(i); if (on && !this.padPrev[i]) fn(); this.padPrev[i] = on; };
    edge(3, () => (this.viewRequested = true));
    edge(2, () => (this.resetRequested = true));
    edge(9, () => (this.pauseRequested = true));
    const trig = (i: number) => clamp(gp.buttons[i]?.value ?? 0, 0, 1);
    const out = { steer: gp.axes[0] ?? 0, gas: trig(7), brake: trig(6), hb: b(0) || b(1), kick: b(4) || b(5) };
    this.padActive = this.padActive || Math.abs(out.steer) > 0.2 || out.gas > 0.1 || out.brake > 0.1;
    // 右スティックで見回し
    const rx = gp.axes[2] ?? 0, ry = gp.axes[3] ?? 0;
    this.padLooking = Math.abs(rx) > 0.15 || Math.abs(ry) > 0.15;
    if (this.padLooking) {
      this.lookYaw = Math.atan2(Math.sin(this.lookYaw - expo(rx, 2) * 0.05), Math.cos(this.lookYaw - expo(rx, 2) * 0.05));
      this.lookPitch = clamp(this.lookPitch - expo(ry, 2) * 0.03, -0.9, 1.2);
    }
    return out;
  }

  private approach(v: number, target: number, step: number) {
    return v < target ? Math.min(target, v + step) : Math.max(target, v - step);
  }
}
