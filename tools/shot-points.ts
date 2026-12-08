/**
 * 目で見る点検 (E4) の視点の一覧を 地図のデータから作る (入口・地図の端・川と線路の交点・立体交差)。
 * 使い方: README の「写真の点検」。出力: JSON (地図ごとの 視点 [カメラ x, z, 地面からの高さ, 見る先 x, z, 高さ])
 */
import { TownStage } from '../src/stage/town/index';
import { createCity } from '../src/stage/city/index';

type Cam = [number, number, number, number, number, number];
interface Pt { map: 'town' | 'city'; group: string; name: string; cam: Cam }

const out: Pt[] = [];
for (const [map, S] of [['town', new TownStage()], ['city', createCity()]] as const) {
  const hf = S.terrain.hf, net = S.net;
  const add = (group: string, name: string, cam: Cam) => out.push({ map, group, name, cam });
  // 入口 (トンネルの坑口): 外から手前 45 m の目の高さと、上空から
  for (const t of S.roadside.tunnels) {
    const r = t.road;
    for (const [i, dir, side] of [[t.i0, -1, '始'], [t.i1, 1, '終']] as const) {
      if (dir < 0 ? t.i0 === 0 : t.i1 === r.n - 1) continue;          // 地図の端で終わる側は 坑口がない
      const px = r.x[i], pz = r.z[i], fx = -r.tx[i] * dir, fz = -r.tz[i] * dir;     // 外向き
      const cx = px + fx * 45, cz = pz + fz * 45;
      add('入口', `${t.name} ${side} 正面`, [cx, cz, 3, px, pz, 4]);
      add('入口', `${t.name} ${side} 上空`, [px + fx * 60 - fz * 40, pz + fz * 60 + fx * 40, 60, px, pz, 0]);
      add('入口', `${t.name} ${side} 斜め`, [px + fx * 30 - fz * 35, pz + fz * 30 + fx * 35, 10, px, pz, 5]);
    }
  }
  // 道の端 (行き止まり・街のはずれ): 端が ほかの道路の舗装に載っていない 道路の端 (トンネルの奥を除く)。多い所は 間引く
  const ends: { r: any; i: number }[] = [];
  for (const r of net.roads) {
    if (r.type === 'railway') continue;
    for (const i of [0, r.n - 1]) {
      if (r.struct[i]) continue;
      let joined = false;
      net.forEachNear(r.x[i], r.z[i], net.maxHw + 25, (o: any, _k: number, _t: number, d: number) => { if (o !== r && d <= o.hw + 12) joined = true; });
      if (!joined) ends.push({ r, i });
    }
  }
  const step = Math.max(1, Math.floor(ends.length / 12));
  ends.filter((_, k) => k % step === 0).slice(0, 12).forEach(({ r, i }) => {
    const x = r.x[i], z = r.z[i], dir = i === 0 ? 1 : -1, tx = r.tx[i] * dir, tz = r.tz[i] * dir;      // 道路の内向き
    add('道の端', `${r.name ?? r.id} (${x.toFixed(0)}, ${z.toFixed(0)})`, [x + tx * 40, z + tz * 40, 5, x, z, 1]);
  });
  // 川と線路・立体交差: 橋の中央を 横から
  const bs = S.town.bridges as { road: any; i0: number; i1: number }[];
  const pick = bs.filter((b, k) => b.road.type === 'railway' || k % Math.max(1, Math.floor(bs.length / 8)) === 0).slice(0, 14);
  for (const b of pick) {
    const r = b.road, m = Math.round((b.i0 + b.i1) / 2), x = r.x[m], z = r.z[m], nx = -r.tz[m], nz = r.tx[m];
    add('橋・立体交差', `${r.name ?? r.id} s${r.s[m].toFixed(0)}`, [x + nx * 45, z + nz * 45, 8, x, z, 0]);
  }
  void hf;
}
process.stdout.write(JSON.stringify(out));
