import * as THREE from 'three';
import { makeCanvas } from './textures';

export const EYE = new THREE.Vector3(0.36, 1.18, 0.15);
export const MIRROR_W = 0.25;
export const MIRROR_H = 0.073;

export interface ClusterState { kmh: number; rpm: number; gear: number; }

export class Cockpit {
  readonly group = new THREE.Group();
  private wheel = new THREE.Group();
  private gauge = makeCanvas(512, 192);
  private gaugeTex: THREE.CanvasTexture;
  private info = makeCanvas(256, 160);
  private infoTex: THREE.CanvasTexture;
  mirror: THREE.Mesh;
  private lastInfo = '';
  private mats: THREE.MeshStandardMaterial[] = [];

  constructor(mirrorTex: THREE.Texture) {
    const g = this.group;
    const dark = new THREE.MeshStandardMaterial({ color: 0x2e3036, roughness: 0.8 });
    const trim = new THREE.MeshStandardMaterial({ color: 0x42454d, roughness: 0.6, metalness: 0.2 });
    const leather = new THREE.MeshStandardMaterial({ color: 0x25272d, roughness: 0.55 });
    const roofM = new THREE.MeshStandardMaterial({ color: 0x8c8a84, roughness: 0.95 });
    const paint = new THREE.MeshStandardMaterial({ color: 0x9c1d1d, roughness: 0.3, metalness: 0.35 });
    this.mats = [dark, trim, leather, roofM, paint];
    for (const m of this.mats) m.emissive.copy(m.color);
    const box = (w: number, h: number, d: number, m: THREE.Material, x: number, y: number, z: number) => {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m); mesh.position.set(x, y, z); g.add(mesh); return mesh;
    };
    const strut = (m: THREE.Material, a: THREE.Vector3, b: THREE.Vector3, t: number) => {
      const len = a.distanceTo(b);
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(t, len, t), m);
      mesh.position.copy(a).add(b).multiplyScalar(0.5);
      mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize());
      g.add(mesh); return mesh;
    };

    // ダッシュボードとボンネット
    box(1.72, 0.32, 0.55, dark, 0, 0.84, -0.72);
    box(1.72, 0.1, 0.12, trim, 0, 1.0, -0.98);
    box(1.5, 0.12, 1.7, paint, 0, 1.02, -1.9);                   // ボンネット
    box(0.4, 0.07, 0.18, trim, 0.36, 1.03, -0.62).rotation.x = 0.0; // メーターバイザー(薄)
    // 床・ドア・センターコンソール
    box(1.7, 0.05, 2.4, dark, 0, 0.3, 0.4);
    for (const s of [-1, 1]) {
      box(0.07, 0.62, 1.7, dark, s * 0.9, 0.74, 0.3);            // ドア
      box(0.09, 0.05, 1.3, trim, s * 0.87, 1.06, 0.3);            // ベルトライン
      box(0.07, 0.5, 0.16, dark, s * 0.89, 1.3, 0.78);            // Bピラー
      box(0.07, 0.62, 0.2, dark, s * 0.86, 1.28, 1.62);           // Cピラー
    }
    box(0.26, 0.28, 1.0, dark, -0.12, 0.5, -0.1);                 // コンソール
    box(0.5, 0.6, 0.12, leather, -0.55, 0.65, 0.62).rotation.x = -0.12; // 助手席背もたれ
    box(0.2, 0.25, 0.1, leather, -0.55, 1.05, 0.62);              // ヘッドレスト
    box(0.5, 0.65, 0.12, leather, 0.36, 0.7, 0.62);               // 運転席背もたれ
    box(0.2, 0.25, 0.1, leather, 0.36, 1.12, 0.62);
    box(1.5, 0.55, 0.1, leather, 0, 0.78, 1.35);                  // 後席
    box(1.7, 0.04, 0.5, dark, 0, 1.06, 1.7);                      // リアパッケージ

    // 屋根
    box(1.76, 0.05, 2.25, roofM, 0, 1.5, 0.62).position.z = 0.62; // 天井: z=-0.5..1.75
    box(1.76, 0.07, 0.1, dark, 0, 1.47, -0.52);                   // フロントヘッダ
    // Aピラー
    for (const s of [-1, 1]) strut(dark, new THREE.Vector3(s * 0.84, 1.0, -0.98), new THREE.Vector3(s * 0.78, 1.5, -0.52), 0.07);

    // ステアリング
    this.wheel.position.set(EYE.x, 0.86, -0.36);
    this.wheel.rotation.x = -0.35;
    const rim = new THREE.Mesh(new THREE.TorusGeometry(0.15, 0.02, 12, 36), leather);
    this.wheel.add(rim);
    const spokeM = trim;
    for (const a of [0, Math.PI * 0.5, Math.PI]) {
      const sp = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.025, 0.012), spokeM);
      sp.rotation.z = a; sp.visible = a !== Math.PI * 0.5 ? true : true; this.wheel.add(sp);
    }
    const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.04, 16), trim);
    hub.rotation.x = Math.PI / 2; this.wheel.add(hub);
    const mark = new THREE.Mesh(new THREE.BoxGeometry(0.018, 0.03, 0.025), new THREE.MeshBasicMaterial({ color: 0xff3a2a }));
    mark.position.set(0, 0.15, 0.0); this.wheel.add(mark);
    g.add(this.wheel);
    const col = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.04, 0.35, 10), dark);
    col.rotation.x = Math.PI / 2 - 0.35 + Math.PI; col.position.set(EYE.x, 0.82, -0.52); g.add(col);

    // メーター
    this.gaugeTex = new THREE.CanvasTexture(this.gauge.c);
    this.gaugeTex.colorSpace = THREE.SRGBColorSpace; this.gaugeTex.anisotropy = 4;
    const cluster = new THREE.Mesh(new THREE.PlaneGeometry(0.38, 0.38 * 192 / 512), new THREE.MeshBasicMaterial({ map: this.gaugeTex, toneMapped: false }));
    cluster.position.set(EYE.x, 1.065, -0.5); cluster.rotation.x = -0.23; g.add(cluster);

    // センターディスプレイ
    this.infoTex = new THREE.CanvasTexture(this.info.c);
    this.infoTex.colorSpace = THREE.SRGBColorSpace;
    const screen = new THREE.Mesh(new THREE.PlaneGeometry(0.22, 0.22 * 160 / 256), new THREE.MeshBasicMaterial({ map: this.infoTex, toneMapped: false }));
    screen.position.set(-0.12, 1.03, -0.7); screen.rotation.set(-0.45, 0.5, 0, 'YXZ'); g.add(screen);
    this.drawInfo(['COCKPIT', 'DRIVE'], true);

    // ルームミラー
    const mir = new THREE.Group();
    // 向き: 目→鏡の視線が「真後ろやや下 (後席の窓の中央)」へ反射するよう、鏡面の法線を二等分線に合わせる
    mir.position.set(0.0, 1.4, -0.5);
    {
      const toEye = EYE.clone().sub(mir.position).normalize();
      const back = new THREE.Vector3(0, -0.04, 1).normalize();
      const n = toEye.add(back).normalize();
      const m = new THREE.Matrix4().lookAt(mir.position.clone().add(n), mir.position, new THREE.Vector3(0, 1, 0));
      mir.quaternion.setFromRotationMatrix(m);
    }
    mir.add(new THREE.Mesh(new THREE.BoxGeometry(0.27, 0.09, 0.03), dark));
    // 鏡像は左右反転して貼る。RT はトーンマップ前の値なので、ここでトーンマップして本画面と色を揃える
    mirrorTex.wrapS = THREE.RepeatWrapping; mirrorTex.repeat.x = -1; mirrorTex.offset.x = 1;
    this.mirror = new THREE.Mesh(new THREE.PlaneGeometry(MIRROR_W, MIRROR_H), new THREE.MeshBasicMaterial({ map: mirrorTex, color: 0xd8d8d8 }));
    this.mirror.position.z = 0.017; mir.add(this.mirror);
    mir.add(new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.1, 0.02), dark).translateY(0.08).translateZ(-0.04));
    g.add(mir);

    // 鏡面の位置・向き (車ローカル)。ミラーカメラの計算に使う
    mir.updateMatrix();
    this.mirrorCenter.set(0, 0, 0.017).applyMatrix4(mir.matrix);
    this.mirrorRight.set(1, 0, 0).applyQuaternion(mir.quaternion);
    this.mirrorUp.set(0, 1, 0).applyQuaternion(mir.quaternion);
    this.mirrorNormal.set(0, 0, 1).applyQuaternion(mir.quaternion);
  }

  readonly mirrorCenter = new THREE.Vector3();
  readonly mirrorRight = new THREE.Vector3();
  readonly mirrorUp = new THREE.Vector3();
  readonly mirrorNormal = new THREE.Vector3();

  /** 車内の見やすさ用の自己発光(影が無いぶんの環境光の代わり) */
  setLight(k: number) { for (const m of this.mats) m.emissiveIntensity = k; }

  /** ハンドルの回転角 [rad] (右回し=正) */
  setWheelAngle(a: number) { this.wheel.rotation.z = -a; }

  drawCluster(st: ClusterState) {
    const { ctx } = this.gauge;
    ctx.fillStyle = '#07090c'; ctx.fillRect(0, 0, 512, 192);
    const dial = (cx: number, cy: number, r: number, max: number, step: number, labelEvery: number, val: number, red: number, label: string, div: number) => {
      ctx.save(); ctx.translate(cx, cy);
      ctx.strokeStyle = '#2a323d'; ctx.lineWidth = 3; ctx.beginPath(); ctx.arc(0, 0, r, 0, 6.3); ctx.stroke();
      const a0 = (135 * Math.PI) / 180, span = (270 * Math.PI) / 180;
      for (let v = 0; v <= max; v += step) {
        const a = a0 + (v / max) * span, big = (v / step) % labelEvery === 0;
        ctx.strokeStyle = v >= red ? '#ff4d3d' : '#d8e2ee'; ctx.lineWidth = big ? 3 : 1.5;
        ctx.beginPath(); ctx.moveTo(Math.cos(a) * (r - (big ? 13 : 8)), Math.sin(a) * (r - (big ? 13 : 8))); ctx.lineTo(Math.cos(a) * (r - 2), Math.sin(a) * (r - 2)); ctx.stroke();
        if (big) { ctx.fillStyle = '#d8e2ee'; ctx.font = '13px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(String(v / div), Math.cos(a) * (r - 26), Math.sin(a) * (r - 26)); }
      }
      const a = a0 + Math.min(1, Math.max(0, val / max)) * span;
      ctx.strokeStyle = '#ff6a3d'; ctx.lineWidth = 4; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(Math.cos(a) * -8, Math.sin(a) * -8); ctx.lineTo(Math.cos(a) * (r - 8), Math.sin(a) * (r - 8)); ctx.stroke();
      ctx.fillStyle = '#9aa7b6'; ctx.font = '12px sans-serif'; ctx.textAlign = 'center'; ctx.fillText(label, 0, r * 0.52);
      ctx.restore();
    };
    dial(140, 98, 86, 260, 20, 2, st.kmh, 999, 'km/h', 1);
    dial(372, 98, 76, 8000, 500, 2, st.rpm, 6500, 'x1000 rpm', 1000);
    ctx.fillStyle = '#e8f2ff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.font = 'bold 34px sans-serif'; ctx.fillText(String(Math.round(Math.max(0, st.kmh))), 140, 128);
    ctx.font = 'bold 36px sans-serif'; ctx.fillStyle = '#6fe0ff';
    ctx.fillText(st.gear < 0 ? 'R' : st.gear === 0 ? 'N' : String(st.gear), 256, 88);
    ctx.font = '11px sans-serif'; ctx.fillStyle = '#7d8a99'; ctx.fillText('GEAR', 256, 114);
    this.gaugeTex.needsUpdate = true;
  }

  drawInfo(lines: string[], force = false) {
    const key = lines.join('|');
    if (!force && key === this.lastInfo) return;
    this.lastInfo = key;
    const { ctx } = this.info;
    ctx.fillStyle = '#0a1420'; ctx.fillRect(0, 0, 256, 160);
    ctx.fillStyle = '#12304a'; ctx.fillRect(0, 0, 256, 28);
    ctx.fillStyle = '#cfe8ff'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.font = 'bold 15px sans-serif';
    ctx.fillText('● ' + lines[0], 10, 14);
    ctx.font = 'bold 26px sans-serif'; ctx.fillStyle = '#ffffff';
    lines.slice(1).forEach((l, i) => ctx.fillText(l, 12, 56 + i * 34));
    this.infoTex.needsUpdate = true;
  }
}
