export interface CarInput {
  throttle: number;   // 0..1
  brake: number;      // 0..1
  steer: number;      // -1(左)..1(右)
  handbrake: number;  // 0..1
}

export interface Surface {
  grip: number;   // 1 = 舗装路
  drag: number;   // 追加の減速 [m/s^2]
}

const G = 9.81;
const MASS = 1250;
const WHEELBASE = 2.7;
const WHEEL_R = 0.32;
const FINAL = 3.9;
const GEARS = [3.4, 2.1, 1.5, 1.15, 0.9];
const EFF = 0.85;
const IDLE = 900;
const REDLINE = 7000;

export class Car {
  x = 0; z = 0;
  heading = 0;           // three.js の rotation.y と同じ向き (正=左回り)
  vx = 0; vz = 0;
  gear = 1;              // 1..5, -1=R
  rpm = IDLE;
  steerAngle = 0;        // 平滑化後のステア -1..1
  shiftTimer = 0;

  // テレメトリ
  speed = 0;       // m/s (符号付き前進速度)
  vf = 0; vl = 0;
  latAcc = 0;      // 右旋回が+
  longAcc = 0;
  sliding = false;
  slip = 0;        // 0..1 スキール量

  reset(x: number, z: number, heading: number) {
    this.x = x; this.z = z; this.heading = heading;
    this.vx = this.vz = 0; this.gear = 1; this.rpm = IDLE; this.steerAngle = 0;
    this.speed = this.vf = this.vl = this.latAcc = this.longAcc = this.slip = 0;
    this.sliding = false;
  }

  update(dt: number, inp: CarInput, surf: Surface) {
    const h = this.heading;
    const fx = -Math.sin(h), fz = -Math.cos(h);
    const rx = Math.cos(h), rz = -Math.sin(h);
    let vf = this.vx * fx + this.vz * fz;
    let vl = this.vx * rx + this.vz * rz;
    const vf0 = vf;

    const target = inp.steer;
    const rate = (Math.abs(target) > Math.abs(this.steerAngle) ? 3.2 : 4.5) * dt;
    this.steerAngle += Math.max(-rate, Math.min(rate, target - this.steerAngle));

    // ---- 縦方向 ----
    const reversing = inp.brake > 0.05 && vf < 0.6 && inp.throttle < 0.05;
    let engineAcc = 0;
    let resist = 0.12 + 0.0006 * vf * vf + surf.drag;
    this.shiftTimer = Math.max(0, this.shiftTimer - dt);

    if (reversing) {
      this.gear = -1;
      engineAcc = vf > -10 ? -inp.brake * 5.0 : 0;
      this.rpm = IDLE + Math.abs(vf) * 180;
    } else {
      if (this.gear <= 0) this.gear = 1;
      const calc = (g: number) => Math.max((Math.abs(vf) / WHEEL_R) * GEARS[g - 1] * FINAL * (60 / (2 * Math.PI)), inp.throttle > 0.05 ? 1800 : IDLE);
      let rpm = calc(this.gear);
      if (this.shiftTimer === 0) {
        if (rpm > 6300 && this.gear < GEARS.length && inp.throttle > 0.05) { this.gear++; this.shiftTimer = 0.28; }
        else if (rpm < 2200 && this.gear > 1) { this.gear--; this.shiftTimer = 0.15; }
      }
      rpm = calc(this.gear);
      this.rpm += (rpm - this.rpm) * Math.min(1, dt * 14);
      if (vf < -0.5 && inp.throttle > 0.05) {
        resist += 9 * inp.throttle;           // 後退中のアクセルはまずブレーキ
      } else if (this.shiftTimer === 0 && this.rpm < REDLINE) {
        const r2 = GEARS[this.gear - 1] * FINAL;
        const T = Math.max(90, 280 * (1 - ((this.rpm - 4800) / 5200) ** 2));
        const F = (T * r2 * EFF) / WHEEL_R;
        engineAcc = Math.min((F / MASS) * inp.throttle, surf.grip * G * 0.95);
      }
      if (inp.brake > 0.01 && vf > 0.2) resist += inp.brake * 10.5;
    }
    resist += inp.handbrake * 1.2;

    const dv = resist * dt;
    if (Math.abs(vf) <= dv) vf = 0; else vf -= Math.sign(vf) * dv;
    vf += engineAcc * dt;

    // ---- 横方向 (グリップ) ----
    const gripAcc = surf.grip * G * 1.25 * (1 - 0.7 * inp.handbrake);
    const need = -vl / dt;
    this.sliding = Math.abs(need) > gripAcc;
    const la = this.sliding ? Math.sign(need) * gripAcc * 0.82 : need;
    vl += la * dt;
    if (this.sliding) {
      const loss = Math.min(Math.abs(vl) * 0.35, 6) * dt;
      vf -= Math.sign(vf) * Math.min(Math.abs(vf), loss);
    }

    // ---- ヨー ----
    const speedAbs = Math.abs(vf);
    const maxSteer = 0.52 / (1 + (speedAbs / 20) ** 2);
    const delta = this.steerAngle * maxSteer;
    let yawRate = (vf / WHEELBASE) * Math.tan(delta);         // 右旋回が+
    const yawCap = ((gripAcc * 1.18) / Math.max(speedAbs, 3)) * (1 + inp.handbrake * 0.9);
    yawRate = Math.max(-yawCap, Math.min(yawCap, yawRate));

    this.vx = fx * vf + rx * vl;
    this.vz = fz * vf + rz * vl;
    this.heading -= yawRate * dt;
    this.x += this.vx * dt;
    this.z += this.vz * dt;

    this.vf = vf; this.vl = vl; this.speed = vf;
    this.latAcc = yawRate * vf;
    this.longAcc = (vf - vf0) / dt;
    const slipTarget = this.sliding ? Math.min(1, (Math.abs(need) - gripAcc) / 8 + 0.35) : Math.min(0.5, Math.abs(vl) / 6);
    this.slip += (slipTarget - this.slip) * Math.min(1, dt * 10);
    if (speedAbs < 3) this.slip *= 0.8;
  }

  /** ガードレール衝突: 法線(nx,nz)方向の速度成分を反射・減衰。衝突の強さを返す */
  bounce(nx: number, nz: number) {
    const vn = this.vx * nx + this.vz * nz;
    if (vn < 0) {
      this.vx -= 1.25 * vn * nx;
      this.vz -= 1.25 * vn * nz;
      this.vx *= 0.85; this.vz *= 0.85;
      return -vn;
    }
    return 0;
  }
}
