/**
 * Blender で 作った 外装 (glTF, tools/blender/) を ゲームの 車体 (BodyLike) に する。今は R33 (src/assets/r33.glb)。
 *
 * glTF の 決まり (tools/blender/r33/build.py が 書き出す):
 *   - 座標: Y 上・-Z 前・原点は 地面の 車の 中心 (ゲームの 車と 同じ)。
 *   - 部品の 名前: body (外板) / interior_shell (内張り: 天井・ドア・柱) / interior (座席・ダッシュボードなど) /
 *     steering (ハンドル) / wheel_FL・FR・RL・RR (回る) /
 *     caliper_* (回らない) / それ以外は 灯火・ガラス・ナンバー・隙間など。
 *   - 材質の 名前: 塗装は paint で 始まる。夜に 光るのは headlamp・foglamp・taillamp・amber で 始まるもの
 *     (glTF には 発光 0 で 入っているので、ここで 色を 付けて 点ける)。ガラスは glass。
 * 運転席視点 (setCockpitView) では 内装 (cockpit.ts が 描く)・ガラス・前の 部品を 隠す。内張りは 残す (車体の 裏 = 塗装の 色が 見えないように)。
 * 車外視点では 内装は この glTF の もの (cockpit.ts は 運転手と ハンドルだけ 残す: CockpitLike.setExteriorView)。
 */
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import type { BodyLike } from './body-kit';

/** 読み込んだ glTF (起動時に 1 回)。失敗したら null (呼ぶ側は 今までの 車体を 使う) */
export async function loadR33Model(): Promise<THREE.Group | null> {
  if (new URLSearchParams(location.search).has('oldbody')) return null;     // 比べる用: ?oldbody で 今までの 車体
  try {
    const l = new GLTFLoader(); l.setMeshoptDecoder(MeshoptDecoder);
    // 公開先が .glb を 配れないので data URL として 別の JS (チャンク) に 入れて 読む
    const r33Url = (await import('./assets/r33.glb?inline')).default as string;
    // fetch を 使わない (公開先は connect-src で data: の 取得を 止めることが ある): base64 を 自分で 戻して parse する
    const bin = atob(r33Url.slice(r33Url.indexOf(',') + 1));
    const buf = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
    // 画像 (AO) も fetch を 避ける: GLTFLoader は createImageBitmap が あると blob: を fetch する。ない扱いに して <img> 経由で 読ませる
    const cib = (globalThis as { createImageBitmap?: unknown }).createImageBitmap;
    (globalThis as { createImageBitmap?: unknown }).createImageBitmap = undefined;
    try { return (await l.parseAsync(buf.buffer, '')).scene; }
    finally { (globalThis as { createImageBitmap?: unknown }).createImageBitmap = cib; }
  } catch (e) {
    console.warn('R33 の glTF が 読めなかったので 今までの 車体を 使う', e);
    return null;
  }
}

/** 量子化 (meshopt 圧縮で 整数に なっている) を 浮動小数に 戻す。形を 直接 読む 検査や 変形の 焼き込みの ため */
function toFloat(g: THREE.BufferGeometry) {
  const out = new THREE.BufferGeometry();
  for (const [k, a] of Object.entries(g.attributes)) {
    const src = a as THREE.BufferAttribute;
    const n = src.count, s = src.itemSize, arr = new Float32Array(n * s);
    for (let i = 0; i < n; i++) for (let c = 0; c < s; c++) arr[i * s + c] = src.getComponent(i, c);
    out.setAttribute(k, new THREE.BufferAttribute(arr, s));
  }
  if (g.index) out.setIndex(g.index.clone());
  for (const gr of g.groups) out.addGroup(gr.start, gr.count, gr.materialIndex);
  return out;
}

const LAMP_COLOR: Record<string, number> = { headlamp: 0xfff3dc, foglamp: 0xfff0c8, taillamp: 0xff1a0e, amber: 0xff8a1a };
const kindOf = (name: string) => Object.keys(LAMP_COLOR).find((k) => name.startsWith(k));

export class GltfBody implements BodyLike {
  readonly group = new THREE.Group();
  readonly wheels = new THREE.Group();
  readonly cowlZ: number;
  readonly hasInterior = true;
  private interior = new THREE.Group();
  private frontParts: THREE.Object3D[] = [];
  private mats = new Set<THREE.MeshStandardMaterial>();
  private glass: THREE.MeshStandardMaterial[] = [];
  private lamps: { kind: string; m: THREE.MeshStandardMaterial }[] = [];
  private pivots: THREE.Group[] = [];
  private spins: THREE.Group[] = [];
  private spin = 0;
  private tireR = 0.306;

  constructor(src: THREE.Group, frontZ = -2.23) {
    const root = src.clone(true);          // 形と 材質は 元と 共有 (車体は 1 台ぶんしか 作らない)
    root.updateMatrixWorld(true);
    const wheelNodes: THREE.Object3D[] = [], calipers: THREE.Object3D[] = [];
    const parts: { node: string; mesh: THREE.Mesh }[] = [];
    for (const node of [...root.children]) {
      if (node.name.startsWith('wheel_')) { wheelNodes.push(node); continue; }
      if (node.name.startsWith('caliper_')) { calipers.push(node); continue; }
      if (node.name === 'steering') continue;
      node.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh) return;
        const g = toFloat(m.geometry); g.applyMatrix4(m.matrixWorld);
        g.computeBoundingBox(); g.computeBoundingSphere();
        parts.push({ node: node.name, mesh: new THREE.Mesh(g, m.material) });
      });
    }
    // 外板の 塗装 (ボンネットを 含む) を 先頭に (検査 tools/swap-check.cjs が group.children[0] を ボンネットとして 読む)
    const isHood = (p: { node: string; mesh: THREE.Mesh }) => p.node === 'body' && (p.mesh.material as THREE.Material).name.startsWith('paint');
    parts.sort((a, b) => Number(isHood(b)) - Number(isHood(a)));
    let cowl = -0.8;
    for (const { node, mesh } of parts) {
      mesh.name = node;
      const mat = mesh.material as THREE.MeshStandardMaterial;
      mesh.castShadow = !mat.transparent; mesh.receiveShadow = true;
      this.register(mat);
      const bb = mesh.geometry.boundingBox!;
      if (node === 'gap_hood') {     // ボンネットの 後ろの 線 (この後ろは 前窓へ 上がる カウル)。線は 両端ほど 後ろなので 中ほど (|x| < 0.4) で 測る
        const pa = mesh.geometry.getAttribute('position'); cowl = -Infinity;
        for (let i = 0; i < pa.count; i++) if (Math.abs(pa.getX(i)) < 0.4) cowl = Math.max(cowl, pa.getZ(i));
      }
      if (node === 'interior') { this.interior.add(mesh); continue; }
      this.group.add(mesh);
      if ((bb.min.z + bb.max.z) / 2 < frontZ + 0.3 && node !== 'body') this.frontParts.push(mesh);
    }
    this.group.add(this.interior);
    this.cowlZ = cowl;
    // 車輪: 位置に 舵の 軸 (pivot)、その中で 回る (spin)。キャリパーは 舵だけ
    for (const w of wheelNodes) {
      const pivot = new THREE.Group(); pivot.position.copy(w.position);
      const spin = new THREE.Group(); pivot.add(spin);
      w.position.set(0, 0, 0); spin.add(w);
      w.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh) return;
        m.castShadow = true; m.receiveShadow = true; this.register(m.material as THREE.MeshStandardMaterial);
      });
      const cal = calipers.find((c) => c.name === 'caliper_' + w.name.slice(6));
      if (cal) {
        cal.position.sub(pivot.position); pivot.add(cal);
        cal.traverse((o) => { if ((o as THREE.Mesh).isMesh) { o.castShadow = true; this.register((o as THREE.Mesh).material as THREE.MeshStandardMaterial); } });
      }
      this.wheels.add(pivot); this.spins.push(spin);
      if (w.name[6] === 'F') this.pivots.push(pivot);
      const b = new THREE.Box3().setFromObject(w); this.tireR = (b.max.y - b.min.y) / 2;
    }
  }

  private register(m: THREE.MeshStandardMaterial) {
    if (this.mats.has(m)) return;
    this.mats.add(m);
    if (m.name === 'glass') this.glass.push(m);
    const k = kindOf(m.name);
    if (k) { m.emissive.set(LAMP_COLOR[k]); m.emissiveIntensity = 0; this.lamps.push({ kind: k, m }); }
  }

  setEnvMap(tex: THREE.Texture | null) {
    for (const m of this.mats) { m.envMap = tex; m.envMapIntensity = m.transparent ? 1.4 : 1; m.needsUpdate = true; }
  }

  /** 車内視点: 内装は cockpit.ts が 描くので 隠す。ガラスも cockpit.ts の ものを 使う。前の 部品は 見えないので 描かない */
  setCockpitView(v: boolean) {
    this.interior.visible = !v;
    for (const m of this.glass) m.visible = !v;
    for (const p of this.frontParts) p.visible = !v;
  }

  /** ライト: head = 前照灯・尾灯・車幅灯、brake = ブレーキ 0..1 */
  setLights(head: boolean, brake: number) {
    for (const { kind, m } of this.lamps) {
      m.emissiveIntensity = kind === 'headlamp' ? (head ? 1.5 : 0)
        : kind === 'foglamp' ? (head ? 4 : 0)
          : kind === 'taillamp' ? 0.06 + (head ? 0.7 : 0) + brake * 2.2
            : head ? 0.6 : 0;
    }
  }

  /** 車輪の 回転と 操舵 */
  update(dt: number, vf: number, delta: number) {
    this.spin -= (vf / this.tireR) * dt;
    this.spin %= Math.PI * 2;
    for (const s of this.spins) s.rotation.x = this.spin;
    for (const p of this.pivots) p.rotation.y = -delta;
  }
}
