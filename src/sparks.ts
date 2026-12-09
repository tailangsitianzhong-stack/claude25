import * as THREE from 'three';

/**
 * 火花 (P4): 車体が 壁・路面を 擦ると 出る 小さな 光の 粒。
 * 粒は 決まった 数 (N) を 使い回す。擦れた 点から 車の 速さの 一部 + ばらつきで 飛び、重力で 落ち、路面で 跳ね、0.2〜0.6 秒で 消える。
 * 黄色 → 橙 → 赤 と 冷めていく。加算合成なので 夜ほど 目立つ。描画は 1 回 (Points)
 */
const N = 240;
const GRAV = 9.81;

function dotTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 32;
  const ctx = c.getContext('2d')!;
  const g = ctx.createRadialGradient(16, 16, 0, 16, 16, 16);
  g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(0.35, 'rgba(255,255,255,0.8)'); g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g; ctx.fillRect(0, 0, 32, 32);
  return new THREE.CanvasTexture(c);
}

export class Sparks {
  readonly points: THREE.Points;
  private pos = new Float32Array(N * 3);
  private col = new Float32Array(N * 3);
  private vel = new Float32Array(N * 3);
  private life = new Float32Array(N);
  private max = new Float32Array(N);
  private floor = new Float32Array(N);
  private next = 0;
  private acc = 0;
  private alive = 0;

  constructor() {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('color', new THREE.BufferAttribute(this.col, 3).setUsage(THREE.DynamicDrawUsage));
    const mat = new THREE.PointsMaterial({ size: 0.2, map: dotTexture(), vertexColors: true, transparent: true, toneMapped: false, depthWrite: false, blending: THREE.AdditiveBlending, fog: true });
    this.points = new THREE.Points(geo, mat);
    this.points.frustumCulled = false;
    this.points.visible = false;
    this.points.renderOrder = 5;
  }

  /**
   * 擦れ: 点 (x, y, z)、擦れる 速さ v [m/s]、車の 速度 (vx, vz)。1 フレームに 1 回。
   * 粒の 数は 速さに 比例 (5 m/s 未満は 出ない、30 m/s で 1 秒に 約 600 粒)
   */
  emit(dt: number, x: number, y: number, z: number, v: number, vx: number, vz: number) {
    if (v < 5) return;
    this.acc += dt * Math.min(700, (v - 5) * 26);
    while (this.acc >= 1) {
      this.acc -= 1;
      const i = this.next; this.next = (this.next + 1) % N;
      const k = 0.35 + Math.random() * 0.45, s = 1.5 + Math.random() * 2.5, a = Math.random() * Math.PI * 2;
      this.pos[i * 3] = x; this.pos[i * 3 + 1] = y + 0.02; this.pos[i * 3 + 2] = z;
      this.vel[i * 3] = vx * k + Math.cos(a) * s; this.vel[i * 3 + 1] = 0.8 + Math.random() * 2.6; this.vel[i * 3 + 2] = vz * k + Math.sin(a) * s;
      this.max[i] = this.life[i] = 0.2 + Math.random() * 0.4;
      this.floor[i] = y;
    }
    this.points.visible = true;
  }

  update(dt: number) {
    if (!this.points.visible) return;
    let alive = 0;
    for (let i = 0; i < N; i++) {
      if (this.life[i] <= 0) { this.col[i * 3] = this.col[i * 3 + 1] = this.col[i * 3 + 2] = 0; continue; }
      this.life[i] -= dt; alive++;
      const j = i * 3;
      this.vel[j + 1] -= GRAV * dt;
      this.vel[j] *= 1 - 1.5 * dt; this.vel[j + 2] *= 1 - 1.5 * dt;
      this.pos[j] += this.vel[j] * dt; this.pos[j + 1] += this.vel[j + 1] * dt; this.pos[j + 2] += this.vel[j + 2] * dt;
      if (this.pos[j + 1] < this.floor[i]) { this.pos[j + 1] = this.floor[i]; this.vel[j + 1] *= -0.35; }
      const t = Math.max(0, this.life[i] / this.max[i]);          // 1 = 生まれた ばかり
      this.col[j] = 1.0; this.col[j + 1] = 0.25 + 0.75 * t; this.col[j + 2] = 0.6 * t * t * t; const f = 0.35 + 0.65 * t; this.col[j] *= f; this.col[j + 1] *= f; this.col[j + 2] *= f;
      if (this.life[i] <= 0) this.col[j] = this.col[j + 1] = this.col[j + 2] = 0;
    }
    this.alive = alive;
    const g = this.points.geometry;
    g.attributes.position.needsUpdate = true; g.attributes.color.needsUpdate = true;
    if (!alive) this.points.visible = false;
  }

  clear() { this.life.fill(0); this.points.visible = false; this.acc = 0; }
  get count() { return this.alive; }
}
