/**
 * 潮見ステージの生成結果の指紋 (C2 の一般化で 出力が変わらないことの確認用)。
 * 道路・地形・敷地・建物・小物・当たり判定・木・田畑・交通・駐車の 数と 値のハッシュを出す
 */
import { TownStage } from '../src/stage/town/index';

const st = new TownStage();
let h = 2166136261 >>> 0;
const mix = (v: number) => { const s = Number.isFinite(v) ? v.toFixed(3) : String(v); for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; } };
const part = (name: string, f: () => void) => { h = 2166136261 >>> 0; f(); console.log(name.padEnd(12), h.toString(16).padStart(8, '0')); };
part('roads', () => { for (const r of st.net.roads) { mix(r.n); for (let i = 0; i < r.n; i += 7) { mix(r.x[i]); mix(r.z[i]); mix(r.h[i]); mix(r.struct[i]); } } });
part('terrain', () => { const hf = st.terrain.hf; mix(hf.nx); mix(hf.nz); mix(hf.x0); mix(hf.z0); for (let k = 0; k < hf.h.length; k += 13) mix(hf.h[k]); for (let k = 0; k < st.terrain.kind.length; k += 11) mix(st.terrain.kind[k]); });
part('lots', () => { for (const l of st.layout.lots) { mix(l.x); mix(l.z); mix(l.w); mix(l.d); } mix(st.layout.groves.length); });
part('buildings', () => { for (const b of st.town.buildings) { mix(b.x0); mix(b.z0); mix(b.x1); mix(b.z1); mix(b.y1); mix(b.floors); mix(b.wall); } });
part('props', () => { for (const p of [...st.town.lamps, ...st.town.poles, ...st.town.signals]) { mix(p.x); mix(p.z); mix(p.y); } mix(st.town.paint.length); mix(st.town.bridges.length); });
part('sites', () => { for (const p of st.sites.pads) { mix(p.poly.length); for (const q of p.poly) { mix(q[0]); mix(q[1]); } } });
part('roadside', () => { const r = st.roadside as unknown as Record<string, unknown[]>; for (const k of Object.keys(r).sort()) mix(Array.isArray(r[k]) ? r[k].length : 0); mix(st.roadside.walls.length); });
part('walls', () => { mix(st.town.walls.length); mix(st.railSide?.walls.length ?? -1); mix(st.farm.walls.length); });
part('farm', () => { mix(st.farm.steads.length); mix(st.farm.greenhouses.length); for (const s of st.farm.steads) { mix(s.yard.x); mix(s.yard.z); } });
part('forest', () => { let n = 0, sx = 0; for (let j = 0; j < st.forest.ncj; j += 3) for (let i = 0; i < st.forest.nci; i += 3) { const c = st.forest.chunk(i, j); n += c.n; for (let k = 0; k < c.data.length; k += 37) sx += c.data[k]; } mix(n); mix(sx); });
part('traffic', () => { mix(st.busStops.length); mix(st.parked.free.size); for (const c of st.parked.free) { mix(c.x); mix(c.z); } mix(st.town.levels.length); mix(st.gates.length); mix(st.gates[0].x); });
