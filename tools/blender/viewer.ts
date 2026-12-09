/**
 * glTF の車を ゲームと 同じ 空・光・映り込み (src/world.ts の World) で 描く 確認用の ページ。
 * tools/blender/view.cjs が 開いて window.__view(...) を 呼び、絵を 撮る。
 * which: 'glb' = /__model.glb (view.cjs が 手元の ファイルを 返す) / 'old' = 今の ゲームの R33 (src/carbody.ts)
 * カメラは Blender の 座標 (X 右・Y 前・Z 上) で 受け取り、three (X 右・Y 上・-Z 前) に 直す。
 */
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { World } from '../../src/world';
import { TIERS } from '../../src/quality';
import { CarBody } from '../../src/carbody';
import type { TimeOfDay } from '../../src/settings';

const canvas = document.getElementById('c') as HTMLCanvasElement;
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
renderer.toneMapping = THREE.ACESFilmicToneMapping;
const world = new World(renderer);
world.applyQuality(TIERS[5]);
const scene = world.scene;
const camera = new THREE.PerspectiveCamera(40, 1, 0.05, 2000);
scene.add(camera);

// 地面 (アスファルトの 色。影を 受ける)
const ground = new THREE.Mesh(new THREE.PlaneGeometry(200, 200).rotateX(-Math.PI / 2),
  new THREE.MeshStandardMaterial({ color: 0x55575a, roughness: 0.95 }));
ground.receiveShadow = true;
scene.add(ground);

const B = (v: number[]) => new THREE.Vector3(v[0], v[2], -v[1]);
let glb: THREE.Object3D | null = null;
let old: CarBody | null = null;
let shown: THREE.Object3D[] = [];
const envMats = new Set<THREE.MeshStandardMaterial>();
/** 夜に 光らせる 材質 (名前 → 発光の 色と 強さ)。P5 で ゲーム側も この名前で 点ける */
const LAMPS: Record<string, [number, number]> = {
  headlamp: [0xfff3dc, 2.5], foglamp: [0xfff0c8, 2.0], taillamp: [0xff1a0e, 1.6], amber: [0xff8a1a, 0.6],
};

async function loadGlb() {
  if (glb) return glb;
  const l = new GLTFLoader(); l.setMeshoptDecoder(MeshoptDecoder);
  const g = await l.loadAsync('/__model.glb');
  g.scene.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    m.castShadow = true; m.receiveShadow = true;
    const mat = m.material as THREE.MeshStandardMaterial;
    envMats.add(mat);
  });
  glb = g.scene;
  return glb;
}

function setEnv(tod: TimeOfDay) {
  world.applyTimeOfDay(tod);
  for (const m of envMats) { m.envMap = world.envMap; m.envMapIntensity = m.transparent ? 1.4 : 1; m.needsUpdate = true; }
  old?.setEnvMap(world.envMap);
  const night = tod === 'night';
  for (const m of envMats) {
    const L = LAMPS[m.name];
    if (L) { m.emissive.set(L[0]); m.emissiveIntensity = night ? L[1] : 0; }
  }
  old?.setLights(night, night ? 0.3 : 0);
}

interface View { which: 'glb' | 'old'; pos: number[]; tgt: number[]; hfov: number; roll?: number; w: number; h: number; tod?: TimeOfDay; zebra?: boolean; hide?: string[] }

/** 縞の 映り込み (面の なめらかさを 見る)。全部の 材質を 白い 鏡に して 横縞の 空を 映す */
let zebraEnv: THREE.Texture | null = null;
const zebraMat = new THREE.MeshStandardMaterial({ color: 0xffffff, metalness: 1, roughness: 0.02 });
const saved = new Map<THREE.Mesh, THREE.Material | THREE.Material[]>();
function zebra(on: boolean, root: THREE.Object3D[]) {
  if (on && !zebraEnv) {
    const c = document.createElement('canvas'); c.width = 1024; c.height = 512;
    const g = c.getContext('2d')!;
    for (let y = 0; y < 512; y += 40) { g.fillStyle = (y / 40) % 2 ? '#111' : '#eee'; g.fillRect(0, y, 1024, 40); }
    const t = new THREE.CanvasTexture(c); t.mapping = THREE.EquirectangularReflectionMapping; t.colorSpace = THREE.SRGBColorSpace;
    zebraEnv = new THREE.PMREMGenerator(renderer).fromEquirectangular(t).texture;
    zebraMat.envMap = zebraEnv;
  }
  for (const r of root) r.traverse((o) => {
    const m = o as THREE.Mesh; if (!m.isMesh) return;
    if (on) { if (!saved.has(m)) saved.set(m, m.material); m.material = zebraMat; }
    else if (saved.has(m)) { m.material = saved.get(m)!; saved.delete(m); }
  });
}

(window as any).__view = async (v: View) => {
  for (const o of shown) scene.remove(o);
  shown = [];
  if (v.which === 'glb') shown.push(await loadGlb());
  else {
    if (!old) { old = new CarBody(); old.setCockpitView(false); old.update(0, 0, 0); }
    shown.push(old.group, old.wheels);
    old.group.traverse((o) => { if ((o as THREE.Mesh).isMesh) o.castShadow = true; });
  }
  for (const o of shown) scene.add(o);
  setEnv(v.tod ?? 'day');
  zebra(!!v.zebra, shown);
  // hide: 名前が これで 始まる 部品を 隠す (例: 車体を 外して 内装を 見る)
  if (glb) glb.traverse((o) => { if (o !== glb && o.parent === glb) o.visible = !(v.hide ?? []).some((h) => o.name.startsWith(h)); });
  renderer.setPixelRatio(1);
  renderer.setSize(v.w, v.h, false);
  canvas.style.width = v.w + 'px'; canvas.style.height = v.h + 'px';
  camera.aspect = v.w / v.h;
  camera.fov = THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(v.hfov) / 2) / camera.aspect));
  camera.position.copy(B(v.pos)); camera.up.set(0, 1, 0); camera.lookAt(B(v.tgt));
  camera.rotateZ(v.roll ?? 0);
  camera.updateProjectionMatrix();
  const cp = camera.position;
  world.update(new THREE.Vector3(0, 0, 0), 0, -1, cp, camera);
  renderer.shadowMap.needsUpdate = true;
  renderer.render(scene, camera);
  renderer.render(scene, camera);
  return renderer.info.render.triangles;
};
(window as any).__ready = true;
