/**
 * C2 の確認用: 潮見ではない 小さな試験の地図 (平らな土地・格子の街路・大通りだけ。川・線路・高速・田畑なし)。
 * 一般化した仕組みが 潮見の前提 (川・線路・湾岸高速など) なしで 動くかを stage-check で確かめる
 */
import type { MapDef } from '../src/stage/town/mapdef';
import { emptyFarm } from '../src/stage/town/mapdef';
import type { RoadDef, TownLayout, Zone } from '../src/stage/town/layout';
import type { P2 } from '../src/stage/geom';

const flat = () => 12;
export const PROBE_DEF: MapDef = {
  key: 'city', name: '試験の街',
  bounds: { x0: -1200, x1: 1200, z0: -1000, z1: 1000 },
  natural: flat,
  coastZ: () => -1e5,
  layout(): TownLayout {
    const roads: RoadDef[] = [];
    const line = (a: P2, b: P2): P2[] => { const n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 2); return Array.from({ length: n + 1 }, (_, i) => [a[0] + (b[0] - a[0]) * i / n, a[1] + (b[1] - a[1]) * i / n] as P2); };
    const add = (id: string, type: RoadDef['type'], pts: P2[]) => roads.push({ id, name: id, type, pts, hs: pts.map(() => 12) });
    for (let x = -600; x <= 600; x += 120) add(x === 0 ? 'avenue' : `sx${x}`, x === 0 ? 'avenue' : Math.abs(x) % 360 === 0 ? 'collector' : 'local', line([x, -480], [x, 480]));
    for (let z = -480; z <= 480; z += 120) add(`sz${z}`, Math.abs(z) % 360 === 0 ? 'collector' : 'local', line([-600, z], [600, z]));
    return { roads, river: [], waterways: [], ponds: [], groves: [], rail: [], town: { x0: -600, x1: 600, z0: -480, z1: 480, cell: 120, cbd: [0, 0] }, lots: [], pois: [], start: { x: 0, z: 300, heading: 0 }, interchanges: [] };
  },
  zoneAt: (_l, x, z): Zone => { const d = Math.hypot(x, z); return d < 250 ? 'cbd' : d < 450 ? 'mixed' : 'res'; },
  keepOut: [],
  cbdFloors: { base: 10, extra: 40, radius: 400, jitter: 5 },
  sites: () => ({ pads: [], islands: [] }),
  farm: () => emptyFarm(),
  signalized: (a, b) => a.rank >= 3 && b.rank >= 3,
  gates: () => [],
};
