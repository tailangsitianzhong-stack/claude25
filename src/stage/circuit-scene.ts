/** 周回サーキットの景色: 平らな草地・コース・木・建物・街灯 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { Track } from '../track';
import { grassTexture, facadeTextures, mulberry32 } from '../textures';
import type { Scenery } from '../world';
import type { Tier } from '../quality';

export class CircuitScenery implements Scenery {
  readonly group = new THREE.Group();
  private treeTrunks!: THREE.InstancedMesh;
  private treeLeaves!: THREE.InstancedMesh;
  private buildingMat!: THREE.MeshStandardMaterial;
  private lampMat!: THREE.MeshStandardMaterial;
  private treeMax = 0;

  constructor(readonly track: Track, aniso: number) {
    const gt = grassTexture(aniso); gt.repeat.set(700, 700);
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(5000, 5000), new THREE.MeshStandardMaterial({ map: gt, roughness: 1 }));
    ground.rotation.x = -Math.PI / 2; ground.receiveShadow = true;
    this.group.add(ground);
    this.group.add(track.buildMeshes(aniso));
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
    this.group.add(this.treeTrunks, this.treeLeaves);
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
    this.group.add(bmesh);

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
    this.group.add(poles, heads);
  }

  applyTod(windows: number, lamps: number) {
    this.buildingMat.emissiveIntensity = windows;
    this.lampMat.emissiveIntensity = lamps;
  }
  setEnvMap() { /* 景色は映り込みを使わない */ }
  setTier(t: Tier) { this.treeTrunks.count = this.treeLeaves.count = Math.min(this.treeMax, t.trees); }
  update() { /* 小さいので常に全部描く */ }
  fogDensityMin() { return 0; }
}
