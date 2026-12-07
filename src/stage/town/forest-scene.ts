/**
 * 山の木の描画 (T2)。InstancedMesh 6 つ (細かい木・簡単な木・林の板 × 針葉樹・広葉樹) を全体で 1 組だけ持ち、
 * 0.25 秒ごと (20 m 動いたか 向きが変わった時) に 自車のまわりの木を選び直して詰め直す。
 * 木は 1 を高さ・樹冠の半径とした形で作り、インスタンスの行列で 大きさ・向きを付ける。色のばらつきは instanceColor。
 * 影は落とさない・受けない (安くするため)。
 */
import * as THREE from 'three';
import type { Forest } from './forest';
import { BUCKETS, FOREST_BUDGET, ForestPicker, INST, type ForestBudget } from './forest-lod';

/** 形を組む小さな道具 (位置・法線・色、添字つき) */
class Mesh {
  pos: number[] = []; nor: number[] = []; col: number[] = []; uv: number[] = []; idx: number[] = [];
  v(x: number, y: number, z: number, nx: number, ny: number, nz: number, c: THREE.Color, u = 0, w = 0) {
    const l = Math.hypot(nx, ny, nz) || 1;
    this.pos.push(x, y, z); this.nor.push(nx / l, ny / l, nz / l); this.col.push(c.r, c.g, c.b); this.uv.push(u, w);
    return this.pos.length / 3 - 1;
  }
  t(a: number, b: number, c: number) { this.idx.push(a, b, c); }
  get tris() { return this.idx.length / 3; }
  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setIndex(this.idx);
    g.computeBoundingSphere();
    return g;
  }
  /** 幹 (側面だけの角柱) */
  trunk(seg: number, r0: number, r1: number, h: number, c: THREE.Color) {
    const base = this.pos.length / 3;
    for (let k = 0; k < seg; k++) {
      const a = (k / seg) * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a);
      this.v(ca * r0, -0.02, sa * r0, ca, 0, sa, c);
      this.v(ca * r1, h, sa * r1, ca, 0, sa, c);
    }
    for (let k = 0; k < seg; k++) {
      const a = base + k * 2, b = base + ((k + 1) % seg) * 2;
      this.t(a, a + 1, b); this.t(b, a + 1, b + 1);
    }
  }
  /** 円錐 (側面 + 底のふた)。頂点の色は 下 cb → 上 ct */
  cone(seg: number, y0: number, y1: number, r: number, cb: THREE.Color, ct: THREE.Color, jit = 0, seed = 0) {
    const ring: number[] = [], H = y1 - y0;
    for (let k = 0; k < seg; k++) {
      const a = (k / seg) * Math.PI * 2 + seed, rr = r * (1 + jit * Math.sin(k * 2.3 + seed * 5)), ca = Math.cos(a), sa = Math.sin(a);
      ring.push(this.v(ca * rr, y0, sa * rr, ca * H, r, sa * H, cb));
    }
    for (let k = 0; k < seg; k++) {
      const a = ((k + 0.5) / seg) * Math.PI * 2 + seed, ca = Math.cos(a), sa = Math.sin(a);
      const ap = this.v(0, y1, 0, ca * H, r, sa * H, ct);
      this.t(ring[k], ap, ring[(k + 1) % seg]);
    }
    // 底 (斜面の下から見上げた時に見える)
    const dark = cb.clone().multiplyScalar(0.7);
    const bot: number[] = [];
    for (let k = 0; k < seg; k++) { const a = (k / seg) * Math.PI * 2 + seed, rr = r * (1 + jit * Math.sin(k * 2.3 + seed * 5)); bot.push(this.v(Math.cos(a) * rr, y0, Math.sin(a) * rr, 0, -1, 0, dark)); }
    if (seg <= 6) { for (let k = 1; k < seg - 1; k++) this.t(bot[0], bot[k], bot[k + 1]); }
    else { const c0 = this.v(0, y0 + H * 0.08, 0, 0, -1, 0, dark); for (let k = 0; k < seg; k++) this.t(c0, bot[k], bot[(k + 1) % seg]); }
  }
  /** 樹冠のかたまり (正二十面体 = 20 三角形、または 正八面体 = 8 三角形)。法線は中心から外向き */
  blob(detail: 'ico' | 'oct', cx: number, cy: number, cz: number, rx: number, ry: number, cb: THREE.Color, ct: THREE.Color, seed: number) {
    const g = detail === 'ico' ? new THREE.IcosahedronGeometry(1, 0) : new THREE.OctahedronGeometry(1, 0);
    const p = g.getAttribute('position');
    // 同じ位置の頂点をまとめて 滑らかにする
    const key = new Map<string, number>(), map: number[] = [];
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i), y = p.getY(i), z = p.getZ(i), k = `${x.toFixed(3)},${y.toFixed(3)},${z.toFixed(3)}`;
      let id = key.get(k);
      if (id === undefined) {
        const j = 1 + 0.16 * Math.sin(x * 7.1 + y * 3.3 + z * 5.7 + seed * 11);
        const c = cb.clone().lerp(ct, Math.max(0, Math.min(1, (y + 1) / 2)));
        id = this.v(cx + x * rx * j, cy + y * ry * j, cz + z * rx * j, x / rx, y / ry, z / rx, c);
        key.set(k, id);
      }
      map.push(id);
    }
    for (let i = 0; i < map.length; i += 3) this.t(map[i], map[i + 1], map[i + 2]);
    g.dispose();
  }
}

const C = (h: number) => new THREE.Color(h);
const BARK = C(0x4a3a2c);

/** 形 (検査からも使う): 0 細かい針葉樹 / 1 細かい広葉樹 / 2 簡単な針葉樹 / 3 簡単な広葉樹 / 4・5 林の板 */
export function buildTreeGeometries() {
  const out: THREE.BufferGeometry[] = [];
  const tris: number[] = [];
  const push = (m: Mesh) => { tris.push(m.tris); out.push(m.geometry()); };
  { // 細かい針葉樹: 幹 + 3 段の円錐 (8 角)
    const m = new Mesh();
    m.trunk(6, 0.1, 0.07, 0.4, BARK);
    m.cone(8, 0.14, 0.64, 1.0, C(0x1f3a24), C(0x2f5530), 0.08, 0.2);
    m.cone(8, 0.38, 0.85, 0.74, C(0x24432a), C(0x355d35), 0.08, 1.1);
    m.cone(8, 0.6, 1.0, 0.48, C(0x2a4c2e), C(0x3f6a3a), 0.06, 2.3);
    push(m);
  }
  { // 細かい広葉樹: 幹 + 2 つのかたまり
    const m = new Mesh();
    m.trunk(6, 0.09, 0.06, 0.55, BARK);
    m.blob('ico', 0.12, 0.58, 0.08, 0.82, 0.3, C(0x3a5826), C(0x5f8436), 1);
    m.blob('ico', -0.18, 0.76, -0.1, 0.62, 0.24, C(0x46672c), C(0x6b9040), 2);
    push(m);
  }
  { // 簡単な針葉樹: 幹 (三角柱) + 5 角の円錐
    const m = new Mesh();
    m.trunk(3, 0.1, 0.08, 0.2, BARK);
    m.cone(5, 0.12, 1.0, 0.88, C(0x213d26), C(0x365e36));
    push(m);
  }
  { // 簡単な広葉樹: 幹 (三角柱) + 正二十面体 (丸い樹冠)
    const m = new Mesh();
    m.trunk(3, 0.09, 0.07, 0.45, BARK);
    m.blob('ico', 0, 0.68, 0, 0.9, 0.36, C(0x3e5d28), C(0x668d3b), 3);
    push(m);
  }
  for (let k = 0; k < 2; k++) { // 林の板: 1 枚 (描く時に 水平にカメラの方を向く。法線は上向き = 地面と同じ明るさ)
    const m = new Mesh(), w = C(0xffffff);
    const a = m.v(-0.5, 0, 0, 0, 1, 0, w, 0, 0), b = m.v(0.5, 0, 0, 0, 1, 0, w, 1, 0);
    const c = m.v(0.5, 1, 0, 0, 1, 0, w, 1, 1), d = m.v(-0.5, 1, 0, 0, 1, 0, w, 0, 1);
    m.t(a, b, c); m.t(a, c, d);
    push(m);
  }
  { // 岩: 角ばった 正二十面体 (底は地面に埋まる)
    const m = new Mesh();
    m.blob('ico', 0, 0.4, 0, 0.55, 0.6, C(0x5f5a4d), C(0x9a937f), 5);
    push(m);
  }
  return { geos: out, tris };
}

/** 林の板の絵 (針葉樹の林 / 広葉樹の林)。下は暗く、てっぺんは明るい */
function clumpTexture(broad: boolean) {
  const W = 256, H = 128, cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const g = cv.getContext('2d')!;
  let seed = broad ? 7 : 3;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const shade = (base: [number, number, number], f: number) => `rgb(${base.map((v) => Math.round(v * f)).join(',')})`;
  const n = broad ? 9 : 11;
  const trees = Array.from({ length: n }, (_, i) => ({ x: (i + 0.5) / n * W + (rnd() - 0.5) * 18, h: H * (0.62 + 0.38 * rnd()), w: (broad ? 0.34 : 0.2) * W * (0.8 + 0.4 * rnd()) }));
  trees.sort((a, b) => b.h - a.h);      // 高い木を奥に
  for (const t of trees) {
    const top = H - t.h;
    if (broad) {
      const base: [number, number, number] = [70, 104, 44];
      for (let k = 0; k < 7; k++) {
        const cx = t.x + (rnd() - 0.5) * t.w * 0.6, cy = top + t.h * (0.15 + 0.45 * rnd()), r = t.w * (0.22 + 0.16 * rnd());
        const gr = g.createRadialGradient(cx - r * 0.3, cy - r * 0.4, r * 0.1, cx, cy, r);
        gr.addColorStop(0, shade(base, 1.25)); gr.addColorStop(1, shade(base, 0.62));
        g.fillStyle = gr; g.beginPath(); g.arc(cx, cy, r, 0, Math.PI * 2); g.fill();
      }
      // 根元の側まで 葉で覆う (板の下端が 黒い帯に見えないように)
      for (let k = 0; k < 3; k++) {
        const cx = t.x + (k - 1) * t.w * 0.28, r = t.w * 0.24, cy = H - r * 0.7;
        g.fillStyle = shade(base, 0.72); g.beginPath(); g.arc(cx, cy, r, 0, Math.PI * 2); g.fill();
      }
    } else {
      const base: [number, number, number] = [40, 70, 44];
      for (let k = 0; k < 3; k++) {
        const y0 = top + t.h * (0.08 + k * 0.3), y1 = k === 2 ? H : Math.min(H, y0 + t.h * 0.5), w = t.w * (0.55 + k * 0.25);
        const gr = g.createLinearGradient(0, y0, 0, y1);
        gr.addColorStop(0, shade(base, 1.25)); gr.addColorStop(1, shade(base, 0.6));
        g.fillStyle = gr; g.beginPath(); g.moveTo(t.x, y0); g.lineTo(t.x + w / 2, y1); g.lineTo(t.x - w / 2, y1); g.closePath(); g.fill();
      }
    }
  }
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 2;
  return tex;
}

export class ForestScene {
  readonly group = new THREE.Group();
  readonly picker: ForestPicker;
  private meshes: THREE.InstancedMesh[] = [];
  private budget: ForestBudget = FOREST_BUDGET[3];
  private last = { x: 1e9, z: 1e9, fx: 0, fz: 0, t: -1e9 };
  private dirty = true;
  private frustum = new THREE.Frustum();
  private sphere = new THREE.Sphere();
  private pm = new THREE.Matrix4();
  private col = new THREE.Color();
  /** 選び直しにかかった時間 [ms] (計測用) */
  lastMs = 0;
  private wind = { value: 0 };

  constructor(readonly forest: Forest) {
    this.picker = new ForestPicker(forest);
    const { geos } = buildTreeGeometries();
    const treeMat = new THREE.MeshLambertMaterial({ vertexColors: true });
    // 風の揺れ: 木の上ほど大きく、1 本ごとに位相をずらして ゆっくり (根元の動きはゼロ)
    treeMat.onBeforeCompile = (sh) => {
      sh.uniforms.uWind = this.wind;
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nuniform float uWind;')
        .replace('#include <begin_vertex>', `#include <begin_vertex>
        {
          float ph = instanceMatrix[3].x * 0.071 + instanceMatrix[3].z * 0.053;
          float hh = transformed.y * transformed.y;
          transformed.x += (sin(uWind * 1.3 + ph) + 0.5 * sin(uWind * 2.9 + ph * 1.7)) * 0.022 * hh;
          transformed.z += (sin(uWind * 1.1 + ph * 1.3) + 0.5 * sin(uWind * 2.3 + ph)) * 0.016 * hh;
        }`);
    };
    const rockMat = new THREE.MeshLambertMaterial({ vertexColors: true });
    const cardMats = [false, true].map((b) => {
      const m = new THREE.MeshLambertMaterial({ map: clumpTexture(b), alphaTest: 0.45, side: THREE.DoubleSide });
      m.onBeforeCompile = (sh) => {
        // 法線は上向きのまま (裏から見ても暗い影絵にならない)
        sh.fragmentShader = sh.fragmentShader.replace('#include <normal_fragment_begin>', 'float faceDirection = 1.0;\nvec3 normal = normalize( vNormal );\nvec3 nonPerturbedNormal = normal;');
        // 板は 水平にカメラの方を向ける (上から見ても X にならない)。幅・高さは インスタンスの大きさ
        sh.vertexShader = sh.vertexShader.replace('#include <project_vertex>', `
        vec3 bbC = instanceMatrix[3].xyz;
        vec3 bbR = normalize(vec3(viewMatrix[0][0], 0.0, viewMatrix[2][0]));
        // 上から見下ろす時は 板の上を カメラから遠い側へ倒す (樹冠を上から見た面になる)
        vec3 bbV = normalize(cameraPosition - bbC);
        float bbT = clamp(asin(clamp(bbV.y, 0.0, 1.0)), 0.0, 1.1) * 0.85;
        vec2 bbL = -normalize(bbV.xz + vec2(1e-4, 0.0));
        vec3 bbU = vec3(bbL.x * sin(bbT), cos(bbT), bbL.y * sin(bbT));
        vec3 bbW = bbC + bbR * transformed.x * length(instanceMatrix[0].xyz) + bbU * transformed.y * instanceMatrix[1][1];
        vec4 mvPosition = viewMatrix * vec4(bbW, 1.0);
        gl_Position = projectionMatrix * mvPosition;`);
      };
      return m;
    });
    for (let b = 0; b < BUCKETS; b++) {
      const cap = this.picker.out[b].length / INST;
      const m = new THREE.InstancedMesh(geos[b], b === 6 ? rockMat : b < 4 ? treeMat : cardMats[b - 4], cap);
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      m.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3);
      m.instanceColor.setUsage(THREE.DynamicDrawUsage);
      m.count = 0;
      m.frustumCulled = false;
      m.castShadow = m.receiveShadow = false;
      m.name = `forest${b}`;
      this.meshes.push(m);
      this.group.add(m);
    }
    forest.solidOn = true;       // 木が見えるので 道ばたの幹に当たる
  }

  /** 木を出す/出さない (実機で fps を比べる用: URL に ?trees=off)。切ると 幹の当たり判定も切れる */
  set enabled(on: boolean) { this.group.visible = on; this.forest.solidOn = on; }
  get enabled() { return this.group.visible; }

  setBudget(b: ForestBudget) { if (b !== this.budget) { this.budget = b; this.dirty = true; } }

  /** 毎フレーム。camera があれば 画面の外 (50 m より先) を除く */
  update(cam: THREE.Vector3, camera?: THREE.Camera, now = performance.now()) {
    this.wind.value = now * 0.001;
    let fx = 0, fz = -1;
    if (camera) { const e = camera.matrixWorld.elements; fx = -e[8]; fz = -e[10]; const l = Math.hypot(fx, fz) || 1; fx /= l; fz /= l; }
    const L = this.last, moved = Math.hypot(cam.x - L.x, cam.z - L.z), turned = Math.acos(Math.max(-1, Math.min(1, fx * L.fx + fz * L.fz)));
    const due = now - L.t >= 250;
    if (!this.dirty && !(due && (moved > 20 || turned > 0.12 || this.picker.pending)) && moved < 60) return;
    const t0 = performance.now();
    this.dirty = false;
    L.x = cam.x; L.z = cam.z; L.fx = fx; L.fz = fz; L.t = now;
    let vis = (_x: number, _y: number, _z: number, _r: number) => true;
    if (camera) {
      this.pm.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      this.frustum.setFromProjectionMatrix(this.pm);
      const s = this.sphere, f = this.frustum;
      vis = (x, y, z, r) => { s.center.set(x, y, z); s.radius = r; return f.intersectsSphere(s); };
    }
    this.picker.pick(cam.x, cam.z, this.budget, vis);
    for (let b = 0; b < BUCKETS; b++) this.fill(b);
    this.lastMs = performance.now() - t0;
  }

  private fill(b: number) {
    const m = this.meshes[b], src = this.picker.out[b], n = this.picker.count[b];
    const mat = m.instanceMatrix.array as Float32Array, colr = m.instanceColor!.array as Float32Array, c = this.col;
    const card = b === 4 || b === 5, rock = b === 6;
    for (let k = 0; k < n; k++) {
      const o = k * INST, x = src[o], y = src[o + 1] - (card ? 0.6 : 0), z = src[o + 2], s = src[o + 3], h = src[o + 4], r = src[o + 5], t = src[o + 6], kind = src[o + 7];
      const cs = Math.cos(r), sn = Math.sin(r), e = k * 16;
      mat[e] = cs * s; mat[e + 1] = 0; mat[e + 2] = -sn * s; mat[e + 3] = 0;
      mat[e + 4] = 0; mat[e + 5] = h; mat[e + 6] = 0; mat[e + 7] = 0;
      mat[e + 8] = sn * s; mat[e + 9] = 0; mat[e + 10] = cs * s; mat[e + 11] = 0;
      mat[e + 12] = x; mat[e + 13] = y; mat[e + 14] = z; mat[e + 15] = 1;
      if (rock) { const f = 0.8 + 0.4 * t; c.setRGB(f, f * 0.97, f * 0.92); }
      else if (card) {
        // 板: 広葉樹の割合 (t) で 少し黄緑に、本数のばらつきで 明るさを少し
        const f = 0.9 + 0.08 * Math.sin(x * 0.37 + z * 0.21);
        c.setRGB(f * (0.92 + 0.12 * t), f, f * (0.95 - 0.08 * t));
      } else if (kind === 2) c.setRGB(1.12, 1.04, 0.78);       // 低木 (稜線の笹・灌木): 黄みがかる
      else { const f = 0.84 + 0.32 * t; c.setRGB(f * (0.94 + 0.12 * Math.sin(t * 17)), f, f * (0.92 + 0.08 * Math.cos(t * 23))); }
      colr[k * 3] = c.r; colr[k * 3 + 1] = c.g; colr[k * 3 + 2] = c.b;
    }
    m.count = n;
    m.instanceMatrix.needsUpdate = true;
    m.instanceColor!.needsUpdate = true;
  }

  /** 統計 (描画命令・三角形) */
  stats() {
    let calls = 0, tris = 0;
    for (const m of this.meshes) if (m.count > 0) { calls++; tris += m.count * (m.geometry.index!.count / 3); }
    return { calls, tris };
  }
}
