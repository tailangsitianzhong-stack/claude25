/** 四角形・三角形を積んで1つの BufferGeometry にする (位置・法線・色・UV) */
import * as THREE from 'three';

export class Buf {
  pos: number[] = []; nor: number[] = []; col: number[] = []; uv: number[] = []; idx: number[] = [];
  get count() { return this.pos.length / 3; }
  /** 4点の四角形 (a,b,c,d は反時計回り = 上から見て) */
  quad(a: number[], b: number[], c: number[], d: number[], color: THREE.Color | null, uvs?: number[]) {
    const k = this.count;
    this.pos.push(...a, ...b, ...c, ...d);
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = d[0] - a[0], vy = d[1] - a[1], vz = d[2] - a[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
    for (let i = 0; i < 4; i++) this.nor.push(nx, ny, nz);
    if (color) for (let i = 0; i < 4; i++) this.col.push(color.r, color.g, color.b);
    if (uvs) this.uv.push(...uvs);
    this.idx.push(k, k + 1, k + 2, k, k + 2, k + 3);
  }
  /** 三角形 (a,b,c 反時計回り) */
  tri(a: number[], b: number[], c: number[], color: THREE.Color | null, uvs?: number[]) {
    const k = this.count;
    this.pos.push(...a, ...b, ...c);
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
    for (let i = 0; i < 3; i++) this.nor.push(nx, ny, nz);
    if (color) for (let i = 0; i < 3; i++) this.col.push(color.r, color.g, color.b);
    if (uvs) this.uv.push(...uvs);
    this.idx.push(k, k + 1, k + 2);
  }
  /** 向きのそろった箱 (中心 c、軸 u (長さ方向)・v (幅)・上、半分の大きさ) */
  box(c: number[], ux: number, uz: number, hl: number, hw: number, y0: number, y1: number, color: THREE.Color, uv?: number[]) {
    const vx = -uz, vz = ux;
    const P = (a: number, b: number, y: number) => [c[0] + ux * a * hl + vx * b * hw, y, c[2] + uz * a * hl + vz * b * hw];
    const C = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
    const uvq = uv ? [uv[0], uv[1], uv[0], uv[1], uv[0], uv[1], uv[0], uv[1]] : undefined;
    for (let k = 0; k < 4; k++) { const [a, b] = C[k], [a2, b2] = C[(k + 1) % 4]; this.quad(P(a, b, y0), P(a2, b2, y0), P(a2, b2, y1), P(a, b, y1), color, uvq); }
    this.quad(P(-1, -1, y1), P(1, -1, y1), P(1, 1, y1), P(-1, 1, y1), color, uvq);
  }
  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    if (this.col.length) g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    if (this.uv.length) g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setIndex(this.idx);
    g.computeBoundingSphere();
    return g;
  }
}

