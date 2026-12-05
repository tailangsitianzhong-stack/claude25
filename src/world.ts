import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { Track } from './track';
import { grassTexture, facadeTextures, mulberry32 } from './textures';
import type { TimeOfDay } from './settings';

interface TodParams {
  top: number; horizon: number; fog: number; fogDensity: number;
  sunColor: number; sunIntensity: number; sunDir: [number, number, number];
  hemiSky: number; hemiGround: number; hemiIntensity: number;
  exposure: number; windows: number; lamps: number; headlights: boolean;
}

const SHADOW_EXTENT = 42;

const TOD: Record<TimeOfDay, TodParams> = {
  day: { top: 0x2f6fc0, horizon: 0xbcd7ee, fog: 0xbcd7ee, fogDensity: 0.0016, sunColor: 0xfff1da, sunIntensity: 3.0, sunDir: [0.45, 0.62, -0.35],
    hemiSky: 0xbcd7ee, hemiGround: 0x5a6340, hemiIntensity: 1.0, exposure: 1.0, windows: 0, lamps: 0.05, headlights: false },
  sunset: { top: 0x23366e, horizon: 0xf2a070, fog: 0xd58f6c, fogDensity: 0.0021, sunColor: 0xff9650, sunIntensity: 2.4, sunDir: [0.85, 0.13, -0.25],
    hemiSky: 0xe0a080, hemiGround: 0x4a3a30, hemiIntensity: 0.65, exposure: 1.0, windows: 0.5, lamps: 1.0, headlights: false },
  night: { top: 0x040815, horizon: 0x16213d, fog: 0x0f182e, fogDensity: 0.0026, sunColor: 0x8fa0ff, sunIntensity: 0.35, sunDir: [-0.4, 0.7, 0.3],
    hemiSky: 0x33477a, hemiGround: 0x10141f, hemiIntensity: 0.85, exposure: 1.15, windows: 2.2, lamps: 5, headlights: true },
};

export class World {
  readonly scene = new THREE.Scene();
  readonly sun = new THREE.DirectionalLight(0xffffff, 1);
  readonly hemi = new THREE.HemisphereLight(0xffffff, 0x444444, 1);
  readonly sky: THREE.Mesh;
  readonly headlight = new THREE.SpotLight(0xfff0d0, 0, 140, 0.62, 0.55, 1);
  private skyMat: THREE.ShaderMaterial;
  private treeTrunks!: THREE.InstancedMesh;
  private treeLeaves!: THREE.InstancedMesh;
  private buildingMat!: THREE.MeshStandardMaterial;
  private lampMat!: THREE.MeshStandardMaterial;
  private sunDir = new THREE.Vector3();
  private treeMax = 0;
  private texel = 0.1;
  private tmp = new THREE.Vector3();
  private lr = new THREE.Vector3();
  private lu = new THREE.Vector3();
  /** 塗装・ガラス・金属用の映り込み (空だけを PMREM 化、時間帯変更時に作り直す) */
  envMap: THREE.Texture | null = null;
  private pmrem: THREE.PMREMGenerator;
  private envScene = new THREE.Scene();
  private envGround = new THREE.MeshBasicMaterial({ color: 0x333333 });

  constructor(private renderer: THREE.WebGLRenderer, readonly track: Track) {
    const aniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    const scene = this.scene;
    scene.fog = new THREE.FogExp2(0xffffff, 0.0016);

    // 空
    this.skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide, depthWrite: false, fog: false,
      uniforms: {
        top: { value: new THREE.Color() }, horizon: { value: new THREE.Color() },
        sunDir: { value: new THREE.Vector3(0, 1, 0) }, sunColor: { value: new THREE.Color() },
      },
      vertexShader: `varying vec3 vP; void main(){ vP = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
      fragmentShader: `
        uniform vec3 top; uniform vec3 horizon; uniform vec3 sunDir; uniform vec3 sunColor; varying vec3 vP;
        void main(){
          vec3 d = normalize(vP);
          float h = max(d.y, 0.0);
          vec3 c = mix(horizon, top, pow(h, 0.45));
          float s = max(dot(d, normalize(sunDir)), 0.0);
          c += sunColor * (pow(s, 900.0) * 6.0 + pow(s, 14.0) * 0.28);
          if (d.y < 0.0) c = horizon;
          gl_FragColor = vec4(c, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    });
    this.sky = new THREE.Mesh(new THREE.SphereGeometry(1500, 24, 14), this.skyMat);
    this.sky.frustumCulled = false; this.sky.renderOrder = -10;
    scene.add(this.sky);
    this.pmrem = new THREE.PMREMGenerator(renderer);
    const envSky = new THREE.Mesh(new THREE.SphereGeometry(50, 24, 14), this.skyMat);
    const envGround = new THREE.Mesh(new THREE.CircleGeometry(400, 24).rotateX(-Math.PI / 2), this.envGround);
    envGround.position.y = -1.2;
    this.envScene.add(envSky, envGround);

    // 光
    scene.add(this.hemi, this.sun, this.sun.target);
    this.sun.castShadow = true;
    const sc = this.sun.shadow.camera;
    sc.left = -SHADOW_EXTENT; sc.right = SHADOW_EXTENT; sc.top = SHADOW_EXTENT; sc.bottom = -SHADOW_EXTENT; sc.near = 1; sc.far = 260;
    this.sun.shadow.bias = -0.0004; this.sun.shadow.normalBias = 0.04;
    scene.add(this.headlight, this.headlight.target);

    // 地面
    const gt = grassTexture(aniso); gt.repeat.set(700, 700);
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(5000, 5000), new THREE.MeshStandardMaterial({ map: gt, roughness: 1 }));
    ground.rotation.x = -Math.PI / 2; ground.receiveShadow = true;
    scene.add(ground);

    scene.add(track.buildMeshes(aniso));
    this.buildScenery(aniso);
  }

  private farFromTrack(x: number, z: number, minD: number) {
    const m2 = minD * minD, pts = this.track.pts;
    for (let i = 0; i < pts.length; i++) {
      const dx = x - pts[i].x, dz = z - pts[i].z;
      if (dx * dx + dz * dz < m2) return false;
    }
    return true;
  }

  private buildScenery(aniso: number) {
    const tr = this.track, rnd = mulberry32(12345);
    const dummy = new THREE.Object3D();

    // 木
    const MAXT = 1300;
    this.treeTrunks = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.16, 0.26, 2.4, 6), new THREE.MeshStandardMaterial({ color: 0x4a3a2a, roughness: 1 }), MAXT);
    const leafGeo = mergeGeometries([
      new THREE.ConeGeometry(1.9, 3.6, 7).translate(0, 3.6, 0),
      new THREE.ConeGeometry(1.5, 3.0, 7).translate(0, 5.3, 0),
      new THREE.ConeGeometry(1.0, 2.4, 7).translate(0, 6.9, 0),
    ])!;
    this.treeLeaves = new THREE.InstancedMesh(leafGeo, new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.95, flatShading: true }), MAXT);
    const col = new THREE.Color();
    let n = 0, guard = 0;
    while (n < MAXT && guard++ < MAXT * 6) {
      const i = Math.floor(rnd() * tr.N), side = rnd() < 0.5 ? -1 : 1;
      const d = 12 + Math.pow(rnd(), 1.6) * 90;
      const x = tr.pts[i].x + tr.right[i].x * side * d + (rnd() - 0.5) * 8;
      const z = tr.pts[i].z + tr.right[i].z * side * d + (rnd() - 0.5) * 8;
      if (!this.farFromTrack(x, z, 12)) continue;
      const s = 0.7 + rnd() * 0.9;
      dummy.position.set(x, 1.2 * s, z); dummy.rotation.set(0, rnd() * 6.28, 0); dummy.scale.set(s, s, s);
      dummy.updateMatrix();
      this.treeTrunks.setMatrixAt(n, dummy.matrix);
      dummy.position.y = 0;
      dummy.updateMatrix();
      this.treeLeaves.setMatrixAt(n, dummy.matrix);
      col.setHSL(0.27 + rnd() * 0.07, 0.4 + rnd() * 0.15, 0.2 + rnd() * 0.1);
      this.treeLeaves.setColorAt(n, col);
      n++;
    }
    this.treeTrunks.count = this.treeLeaves.count = n;
    this.treeTrunks.castShadow = this.treeLeaves.castShadow = true;
    this.treeLeaves.receiveShadow = true;
    this.scene.add(this.treeTrunks, this.treeLeaves);
    this.treeMax = n;

    // 建物 (UVを寸法に合わせて1ジオメトリに結合)
    const fac = facadeTextures(aniso);
    this.buildingMat = new THREE.MeshStandardMaterial({ map: fac.map, emissiveMap: fac.emissive, emissive: 0xffffff, emissiveIntensity: 0, vertexColors: true, roughness: 0.85 });
    const geos: THREE.BufferGeometry[] = [];
    const placed: [number, number][] = [];
    guard = 0;
    while (geos.length < 55 && guard++ < 2000) {
      const i = Math.floor(rnd() * tr.N), side = rnd() < 0.5 ? -1 : 1;
      const d = 30 + rnd() * 90;
      const x = tr.pts[i].x + tr.right[i].x * side * d, z = tr.pts[i].z + tr.right[i].z * side * d;
      if (!this.farFromTrack(x, z, 26)) continue;
      if (placed.some(([px, pz]) => (px - x) ** 2 + (pz - z) ** 2 < 36 * 36)) continue;
      placed.push([x, z]);
      const w = 10 + rnd() * 14, dd = 10 + rnd() * 12, h = 9 + Math.pow(rnd(), 2) * 46;
      const g = new THREE.BoxGeometry(w, h, dd);
      const uv = g.getAttribute('uv') as THREE.BufferAttribute;
      const faces: [number, number][] = [[dd, h], [dd, h], [0, 0], [0, 0], [w, h], [w, h]];
      for (let f = 0; f < 6; f++) for (let v = 0; v < 4; v++) {
        const k = f * 4 + v;
        if (faces[f][0] === 0) uv.setXY(k, 0.01, 0.01);
        else uv.setXY(k, uv.getX(k) * faces[f][0] / 32, uv.getY(k) * faces[f][1] / 28);
      }
      const tint = new THREE.Color().setHSL(0.08 + rnd() * 0.1, 0.1 + rnd() * 0.1, 0.55 + rnd() * 0.35);
      const colors: number[] = [];
      for (let v = 0; v < 24; v++) colors.push(tint.r, tint.g, tint.b);
      g.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
      g.rotateY(rnd() * Math.PI);
      g.translate(x, h / 2, z);
      geos.push(g);
    }
    const bmesh = new THREE.Mesh(mergeGeometries(geos)!, this.buildingMat);
    bmesh.castShadow = true; bmesh.receiveShadow = true;
    this.scene.add(bmesh);

    // 街灯
    this.lampMat = new THREE.MeshStandardMaterial({ color: 0x222222, emissive: 0xffd9a0, emissiveIntensity: 0 });
    const lampN = Math.floor(tr.N / 10);
    const poles = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.07, 0.1, 7.5, 6).translate(0, 3.75, 0), new THREE.MeshStandardMaterial({ color: 0x555a60, roughness: 0.6 }), lampN);
    const heads = new THREE.InstancedMesh(new THREE.BoxGeometry(0.5, 0.15, 1.6).translate(0, 7.5, 0.7), this.lampMat, lampN);
    for (let k = 0; k < lampN; k++) {
      const i = k * 10, side = k % 2 ? 1 : -1;
      const p = tr.pts[i], r = tr.right[i];
      dummy.position.set(p.x + r.x * side * 8.2, 0, p.z + r.z * side * 8.2);
      // ヘッドが道路側(中心側)に張り出す向き
      dummy.rotation.set(0, Math.atan2(-r.x * side, -r.z * side), 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      poles.setMatrixAt(k, dummy.matrix); heads.setMatrixAt(k, dummy.matrix);
    }
    poles.castShadow = true;
    this.scene.add(poles, heads);
  }

  applyTimeOfDay(tod: TimeOfDay) {
    const p = TOD[tod];
    (this.scene.fog as THREE.FogExp2).color.set(p.fog);
    (this.scene.fog as THREE.FogExp2).density = p.fogDensity;
    this.scene.background = null;
    const u = this.skyMat.uniforms;
    u.top.value.set(p.top); u.horizon.value.set(p.horizon); u.sunColor.value.set(p.sunColor);
    this.sunDir.set(...p.sunDir).normalize();
    u.sunDir.value.copy(this.sunDir);
    if (tod === 'night') u.sunColor.value.multiplyScalar(0.25);
    this.sun.color.set(p.sunColor); this.sun.intensity = p.sunIntensity;
    this.hemi.color.set(p.hemiSky); this.hemi.groundColor.set(p.hemiGround); this.hemi.intensity = p.hemiIntensity;
    this.renderer.toneMappingExposure = p.exposure;
    this.buildingMat.emissiveIntensity = p.windows;
    this.lampMat.emissiveIntensity = p.lamps;
    this.headlight.intensity = p.headlights ? 1100 : 0;
    this.envGround.color.set(p.hemiGround).multiplyScalar(p.hemiIntensity * 0.5);
    const old = this.envMap;
    this.envMap = this.pmrem.fromScene(this.envScene, 0, 0.1, 600).texture;
    old?.dispose();
  }

  /**
   * 画質ティアの適用。影の ON/OFF・方式が変わる時だけシェーダを作り直す (重いので)。
   */
  applyQuality(shadows: boolean, shadowSize: number, soft: boolean, trees: number) {
    const type = soft ? THREE.PCFSoftShadowMap : THREE.PCFShadowMap;
    const recompile = this.renderer.shadowMap.enabled !== shadows || (shadows && this.renderer.shadowMap.type !== type);
    this.renderer.shadowMap.enabled = shadows;
    this.renderer.shadowMap.type = type;
    this.sun.castShadow = shadows;
    if (this.sun.shadow.mapSize.x !== shadowSize) {
      this.sun.shadow.mapSize.set(shadowSize, shadowSize);
      this.sun.shadow.map?.dispose();
      this.sun.shadow.map = null;
    }
    this.texel = (SHADOW_EXTENT * 2) / shadowSize;
    this.treeTrunks.count = this.treeLeaves.count = Math.min(this.treeMax, trees);
    if (recompile) {
      this.scene.traverse((o: THREE.Object3D) => {
        const m = (o as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
        if (Array.isArray(m)) m.forEach((x) => (x.needsUpdate = true)); else if (m) m.needsUpdate = true;
      });
    }
  }

  /**
   * 毎フレーム: 空をカメラに追従。影の範囲は車の少し前方を中心にし、
   * 光源空間でシャドウマップのテクセル単位にスナップして移動時のちらつきを抑える。
   */
  update(carPos: THREE.Vector3, fwdX: number, fwdZ: number, camWorldPos: THREE.Vector3) {
    this.sky.position.copy(camWorldPos);
    const c = this.tmp.set(carPos.x + fwdX * SHADOW_EXTENT * 0.45, 0, carPos.z + fwdZ * SHADOW_EXTENT * 0.45);
    // 光源の右・上ベクトル
    const d = this.sunDir;
    const r = this.lr.set(0, 1, 0).cross(d).normalize();
    const u = this.lu.copy(d).cross(r).normalize();
    const pr = Math.round(c.dot(r) / this.texel) * this.texel;
    const pu = Math.round(c.dot(u) / this.texel) * this.texel;
    const pd = c.dot(d);
    c.copy(r).multiplyScalar(pr).addScaledVector(u, pu).addScaledVector(d, pd);
    this.sun.target.position.copy(c);
    this.sun.position.copy(c).addScaledVector(d, 120);
    this.sun.target.updateMatrixWorld();
  }
}
