import * as THREE from 'three';
import type { TimeOfDay } from './settings';
import type { Tier } from './quality';

/** ステージごとの景色 (地面・道路・建物など) */
export interface Scenery {
  readonly group: THREE.Object3D;
  applyTod(windows: number, lamps: number): void;
  setEnvMap(env: THREE.Texture | null): void;
  setTier(t: Tier): void;
  /** 毎フレーム (描画距離・詳細度の切り替え) */
  update(cam: THREE.Vector3, camera?: THREE.Camera): void;
  /** 描画距離の外を隠すのに必要な霧の濃さ */
  fogDensityMin(): number;
  /** カメラの位置の暗さ (トンネルの中 = 1) */
  shade?(cam: THREE.Vector3): number;
  /** 影を落とす物の高さの目安 (光源を 注視点から この距離に置く。既定 120 m) */
  readonly shadowReach?: number;
}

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
  /** 時間帯で決まる前照灯の明るさ (車側の事情で 毎フレーム 絞る前の値) */
  headlightBase = 0;
  private skyMat: THREE.ShaderMaterial;
  private scenery: Scenery | null = null;
  private tod: TimeOfDay = 'day';
  readonly aniso: number;
  private sunDir = new THREE.Vector3();
  private texel = 0.1;
  private tmp = new THREE.Vector3();
  private shadeK = -1;
  private tunnelSky = new THREE.Color(0xffe6c4);
  private tunnelGround = new THREE.Color(0x6e665a);
  private lr = new THREE.Vector3();
  private lu = new THREE.Vector3();
  /** 塗装・ガラス・金属用の映り込み (空だけを PMREM 化、時間帯変更時に作り直す) */
  envMap: THREE.Texture | null = null;
  private pmrem: THREE.PMREMGenerator;
  private envScene = new THREE.Scene();
  private envGround = new THREE.MeshBasicMaterial({ color: 0x333333 });

  constructor(private renderer: THREE.WebGLRenderer) {
    this.aniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());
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

  }

  setScenery(s: Scenery) {
    if (this.scenery) this.scene.remove(this.scenery.group);
    this.scenery = s;
    this.scene.add(s.group);
  }

  /** 霧: 時間帯の濃さと、描画距離の外を隠す濃さの大きい方 */
  private applyFog() {
    const p = TOD[this.tod];
    (this.scene.fog as THREE.FogExp2).density = Math.max(p.fogDensity, this.scenery?.fogDensityMin() ?? 0);
  }

  applyTimeOfDay(tod: TimeOfDay) {
    const p = TOD[tod];
    this.tod = tod;
    (this.scene.fog as THREE.FogExp2).color.set(p.fog);
    this.applyFog();
    this.scene.background = null;
    const u = this.skyMat.uniforms;
    u.top.value.set(p.top); u.horizon.value.set(p.horizon); u.sunColor.value.set(p.sunColor);
    this.sunDir.set(...p.sunDir).normalize();
    u.sunDir.value.copy(this.sunDir);
    if (tod === 'night') u.sunColor.value.multiplyScalar(0.25);
    this.sun.color.set(p.sunColor); this.sun.intensity = p.sunIntensity;
    this.shadeK = -1;
    this.hemi.color.set(p.hemiSky); this.hemi.groundColor.set(p.hemiGround); this.hemi.intensity = p.hemiIntensity;
    this.renderer.toneMappingExposure = p.exposure;
    this.scenery?.applyTod(p.windows, p.lamps);
    this.headlightBase = this.headlight.intensity = p.headlights ? 1100 : 0;
    this.envGround.color.set(p.hemiGround).multiplyScalar(p.hemiIntensity * 0.5);
    const old = this.envMap;
    this.envMap = this.pmrem.fromScene(this.envScene, 0, 0.1, 600).texture;
    old?.dispose();
    this.scenery?.setEnvMap(this.envMap);
  }

  /**
   * 画質ティアの適用。影の ON/OFF・方式が変わる時だけシェーダを作り直す (重いので)。
   */
  applyQuality(t: Tier) {
    const { shadows, shadowSize, softShadows: soft } = t;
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
    this.scenery?.setTier(t);
    this.applyFog();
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
  update(carPos: THREE.Vector3, fwdX: number, fwdZ: number, camWorldPos: THREE.Vector3, camera?: THREE.Camera) {
    this.sky.position.copy(camWorldPos);
    this.scenery?.update(camWorldPos, camera);
    // トンネルの中: 日差しを消し、空の明るさを照明の色と明るさに置き換える
    const k = this.scenery?.shade?.(camWorldPos) ?? 0;
    if (Math.abs(k - this.shadeK) > 0.004) {
      this.shadeK = k;
      const p = TOD[this.tod];
      this.sun.intensity = p.sunIntensity * (1 - k);
      this.hemi.color.set(p.hemiSky).lerp(this.tunnelSky, k);
      this.hemi.groundColor.set(p.hemiGround).lerp(this.tunnelGround, k);
      this.hemi.intensity = p.hemiIntensity + (1.15 - p.hemiIntensity) * k;
    }
    const c = this.tmp.set(carPos.x + fwdX * SHADOW_EXTENT * 0.45, carPos.y, carPos.z + fwdZ * SHADOW_EXTENT * 0.45);
    // 光源の右・上ベクトル
    const d = this.sunDir;
    const r = this.lr.set(0, 1, 0).cross(d).normalize();
    const u = this.lu.copy(d).cross(r).normalize();
    const pr = Math.round(c.dot(r) / this.texel) * this.texel;
    const pu = Math.round(c.dot(u) / this.texel) * this.texel;
    const pd = c.dot(d);
    c.copy(r).multiplyScalar(pr).addScaledVector(u, pu).addScaledVector(d, pd);
    this.sun.target.position.copy(c);
    const reach = this.scenery?.shadowReach ?? 120;
    this.sun.position.copy(c).addScaledVector(d, reach);
    if (this.sun.shadow.camera.far !== reach + 140) { this.sun.shadow.camera.far = reach + 140; this.sun.shadow.camera.updateProjectionMatrix(); }
    this.sun.target.updateMatrixWorld();
  }
}
