const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

export class Input {
  throttle = 0; brake = 0; steer = 0; handbrake = 0;
  lookYaw = 0; lookPitch = 0;
  resetRequested = false;
  pauseRequested = false;
  viewRequested = false;

  private keys = new Set<string>();
  private padGas = false; private padBrake = false; private padHb = false;
  private wheelRot = 0; private wheelActive = false; private wheelLast = 0;
  private readonly wheelMax = 1.5;
  private lookActive = false; private lookX = 0; private lookY = 0;
  private kbSteer = 0;
  private wheelEl: HTMLElement;

  constructor(canvas: HTMLElement) {
    addEventListener('keydown', (e) => {
      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', ' '].includes(e.key)) e.preventDefault();
      this.keys.add(e.code);
      if (e.code === 'KeyR') this.resetRequested = true;
      if ((e.code === 'KeyC' || e.code === 'KeyV') && !e.repeat) this.viewRequested = true;
      if (e.code === 'Escape' || e.code === 'KeyP') this.pauseRequested = true;
    });
    addEventListener('keyup', (e) => this.keys.delete(e.code));
    addEventListener('blur', () => this.keys.clear());

    // 見回し (キャンバスをドラッグ)
    canvas.addEventListener('pointerdown', (e) => {
      if (this.lookActive) return;
      this.lookActive = true; this.lookX = e.clientX; this.lookY = e.clientY;
      canvas.setPointerCapture(e.pointerId);
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!this.lookActive) return;
      this.lookYaw = clamp(this.lookYaw - (e.clientX - this.lookX) * 0.006, -2.0, 2.0);
      this.lookPitch = clamp(this.lookPitch - (e.clientY - this.lookY) * 0.006, -0.55, 0.6);
      this.lookX = e.clientX; this.lookY = e.clientY;
    });
    const endLook = () => { this.lookActive = false; };
    canvas.addEventListener('pointerup', endLook);
    canvas.addEventListener('pointercancel', endLook);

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
      const on = (e: PointerEvent) => { set(true); el.classList.add('on'); el.setPointerCapture(e.pointerId); e.preventDefault(); };
      const off = () => { set(false); el.classList.remove('on'); };
      el.addEventListener('pointerdown', on);
      el.addEventListener('pointerup', off); el.addEventListener('pointercancel', off); el.addEventListener('lostpointercapture', off);
    };
    hold('gas', (v) => (this.padGas = v));
    hold('brake', (v) => (this.padBrake = v));
    hold('hb', (v) => (this.padHb = v));
    document.getElementById('reset')!.addEventListener('click', () => (this.resetRequested = true));
    document.getElementById('pause')!.addEventListener('click', () => (this.pauseRequested = true));
    document.getElementById('view')!.addEventListener('click', () => (this.viewRequested = true));
  }

  update(dt: number) {
    const k = (c: string) => this.keys.has(c);
    const gas = k('KeyW') || k('ArrowUp') || this.padGas;
    const brk = k('KeyS') || k('ArrowDown') || this.padBrake;
    this.throttle = this.approach(this.throttle, gas ? 1 : 0, dt * (gas ? 4 : 8));
    this.brake = this.approach(this.brake, brk ? 1 : 0, dt * (brk ? 6 : 10));
    this.handbrake = k('Space') || this.padHb ? 1 : 0;

    const kbTarget = (k('KeyD') || k('ArrowRight') ? 1 : 0) - (k('KeyA') || k('ArrowLeft') ? 1 : 0);
    this.kbSteer = this.approach(this.kbSteer, kbTarget, dt * (kbTarget === 0 ? 5 : 2.8));

    if (!this.wheelActive) this.wheelRot = this.approach(this.wheelRot, 0, dt * 3.5);
    this.wheelEl.style.transform = `rotate(${this.wheelRot}rad)`;
    const touchSteer = this.wheelRot / this.wheelMax;
    this.steer = clamp(this.kbSteer + touchSteer, -1, 1);

    if (!this.lookActive) {
      this.lookYaw = this.approach(this.lookYaw, 0, dt * 3);
      this.lookPitch = this.approach(this.lookPitch, 0, dt * 3);
    }
  }

  private approach(v: number, target: number, step: number) {
    return v < target ? Math.min(target, v + step) : Math.max(target, v - step);
  }
}
