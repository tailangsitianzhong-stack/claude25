/** 峠アタックのスタート・ゴールのゲート (柱 2 本と横断幕) と、路面の市松模様の線 */
import * as THREE from 'three';
import type { Course } from './touge';

function bannerTexture(text: string, color: string) {
  const c = document.createElement('canvas'); c.width = 512; c.height = 96;
  const g = c.getContext('2d')!;
  g.fillStyle = color; g.fillRect(0, 0, 512, 96);
  g.fillStyle = '#fff'; g.fillRect(0, 6, 512, 4); g.fillRect(0, 86, 512, 4);
  g.font = 'bold 60px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(text, 256, 50);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  return t;
}
function checkerTexture() {
  const c = document.createElement('canvas'); c.width = 64; c.height = 16;
  const g = c.getContext('2d')!;
  for (let i = 0; i < 16; i++) for (let j = 0; j < 4; j++) { g.fillStyle = (i + j) % 2 ? '#111' : '#eee'; g.fillRect(i * 4, j * 4, 4, 4); }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.magFilter = THREE.NearestFilter;
  return t;
}

export function buildTougeGates(course: Course) {
  const group = new THREE.Group();
  const r = course.road;
  const poleMat = new THREE.MeshStandardMaterial({ color: 0xd8d8d8, roughness: 0.5, metalness: 0.4 });
  const lineMat = new THREE.MeshStandardMaterial({ map: checkerTexture(), roughness: 0.8, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, side: THREE.DoubleSide });
  const gate = (s: number, text: string, color: string) => {
    let i = 0; while (i < r.n - 2 && r.s[i + 1] < s) i++;
    const x = r.x[i], z = r.z[i], tx = r.tx[i], tz = r.tz[i], rx = -tz, rz = tx;
    const y = r.surfaceH(i, 0, 0), w = r.hw + 0.8;
    for (const sd of [-1, 1]) {
      const p = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, 6, 8), poleMat);
      p.position.set(x + rx * w * sd, r.surfaceH(i, 0, sd * r.hw) + 3, z + rz * w * sd);
      p.castShadow = true;
      group.add(p);
    }
    // 横断幕: 両面 (行きも帰りも読めるように 2 枚)
    const tex = bannerTexture(text, color);
    for (const face of [1, -1]) {
      const b = new THREE.Mesh(new THREE.PlaneGeometry(w * 2, 1.1), new THREE.MeshBasicMaterial({ map: tex }));
      b.position.set(x + tx * 0.02 * face, y + 5.2, z + tz * 0.02 * face);
      b.rotation.y = Math.atan2(tx, tz) + (face > 0 ? 0 : Math.PI);
      group.add(b);
    }
    // 路面の線 (車線の幅いっぱい、奥行き 1 m)
    const geo = new THREE.BufferGeometry(), pos: number[] = [], uv: number[] = [];
    const hw = r.hw - 0.3;
    for (const [a, b2, u, v] of [[-1, -0.5, 0, 0], [1, -0.5, 1, 0], [1, 0.5, 1, 1], [-1, -0.5, 0, 0], [1, 0.5, 1, 1], [-1, 0.5, 0, 1]]) {
      const px = x + rx * hw * a + tx * b2, pz = z + rz * hw * a + tz * b2;
      pos.push(px, r.surfaceH(i, 0, hw * a) + 0.02, pz); uv.push(u * (hw / 4), v);
    }
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geo.computeVertexNormals();
    lineMat.map!.wrapS = THREE.RepeatWrapping;
    group.add(new THREE.Mesh(geo, lineMat));
  };
  gate(course.s0, 'START', '#b3121f');
  gate(course.s1, 'FINISH', '#1b3f8f');
  return group;
}
