/** 潮見ステージ (物理側): 道路網 + 地形 + 壁。描画は scene.ts */
import type { Car } from '../../car';
import { SCALE } from '../scale';
import { LEVEL_SEP, RoadNetwork } from '../roads';
import { buildTerrain, Ground, type Terrain } from '../terrain';
import type { TownLayout } from './layout';
import { TOWN_DEF, type MapDef } from './mapdef';
import { furnish, planLots, settleBuildings, type TownData } from './blocks';
import { retainingCollision } from '../retaining';
import { padAt, padGround, type Sites } from './sites';
import { BoxIndex, emptyExtras, type Extras } from './extras';
import { ChannelGround } from './water';
import { furnishRoadside, type Roadside } from './roadside';
import { SiteMap } from './site-map';
import type { Gate, GroundInfo, Pose, Stage } from '../stage';
import { lanePose } from './gates';
import { CrossingSystem } from './crossings';
import { TrainSystem, trainLat } from './trains';
import { CAR as TCAR } from './train-model';
import { railFrame } from './rail-profile';
import { planRailSide, type RailSide } from './rail-side';
import type { Farm } from './farm';
import { KIND_SIZE, TrafficGraph, TrafficSim, agentBoxes } from './traffic';
import { buildParking, ParkedIndex, planBusStops, type BusStop } from './parking';
import { Forest, TRUNK_HALF } from './forest';

const GROUND_MU: Record<number, [number, number]> = {
  [Ground.Grass]: [0.7, 2.5], [Ground.Sand]: [0.55, 4.5], [Ground.Lot]: [0.95, 0.3], [Ground.River]: [0.5, 6],
  [Ground.Verge]: [0.8, 1.5], [Ground.Rock]: [0.75, 1.5], [Ground.Sea]: [0.3, 10],
};

export class TownStage implements Stage {
  readonly kind: 'town' | 'city';
  readonly layout: TownLayout;
  readonly net: RoadNetwork;
  readonly terrain: Terrain;
  readonly town: TownData;
  readonly sites: Sites;
  /** 追加の物 (C5: 歩行者天国・モール) */
  readonly extras: Extras;
  /** 動かない箱 (駐車場の車・ボラード) の索引 */
  readonly boxes: BoxIndex;
  readonly roadside: Roadside;
  readonly buildMs: number;
  private g = { gx: 0, gz: 0 };
  /** 車のいまの高さ (立体交差で上下どちらの路面かを選ぶ)。null = いちばん上 */
  level: number | null = null;
  /** ほかの車 */
  readonly traffic: TrafficSim;
  /** 路上駐車 (止まっている車) */
  readonly parked: ParkedIndex;
  /** バス停 */
  readonly busStops: BusStop[];
  /** 踏切の動き */
  readonly crossings: CrossingSystem;
  readonly trains: TrainSystem;
  /** 山の木 (近づいた所から作る)。道ばた 12 m 以内の木は 幹に当たる */
  readonly forest: Forest;
  /** 用水路のまわりの 走る地面 */
  readonly channels: ChannelGround;
  private wet = { wet: false };
  /** 地面の分類 (E1): 置くものは ここに 立ててよいかを聞く */
  readonly site: SiteMap;
  /** 線路ぎわ: 架線柱と潮見駅 */
  readonly railSide: RailSide | null;
  /** 田舎の部品: 農家の屋敷・ビニールハウス・かかし・ポンプ小屋 */
  readonly farm: Farm;
  /** この相対速度 [m/s] を超えてぶつかった車 (game が音などに使う) */
  lastCarHit = 0;
  /** 電車にぶつかった時刻と その踏切 (game が 約 2 秒後に 踏切の手前へ戻す) */
  trainHit: { at: number; gate: number; side: number } | null = null;
  /** 遮断かんを折った回数 (game がメッセージに使う) */
  barrierHits = 0;

  /** マップ移動の出入口 */
  readonly gates: Gate[];
  /** 生成の段階ごとの時間 [ms] (検査用) */
  readonly phaseMs: Record<string, number> = {};

  constructor(readonly def: MapDef = TOWN_DEF) {
    this.kind = def.key;
    const t0 = Date.now();
    let tl = t0;
    const lap = (k: string) => { const t = Date.now(); this.phaseMs[k] = (this.phaseMs[k] ?? 0) + t - tl; tl = t; };
    this.layout = def.layout();
    lap('layout');
    this.net = new RoadNetwork(this.layout.roads, def.bounds);
    lap('net');
    this.layout.lots = planLots(this.layout, this.net, def);
    lap('lots');
    this.sites = def.sites(this.layout, this.net);
    lap('sites');
    this.terrain = buildTerrain(this.layout, this.net, this.sites, def);
    lap('terrain');
    this.site = new SiteMap(this.net, this.terrain, this.sites, this.layout);
    this.town = furnish(this.layout, this.net, this.terrain, def, this.site);
    lap('town');
    const nb = this.town.buildings.length;
    this.roadside = furnishRoadside(this.layout, this.net, this.terrain, this.sites, this.town, this.site, def);
    lap('roadside');
    this.extras = def.extras?.(this) ?? emptyExtras();
    this.boxes = new BoxIndex(this.extras.boxes);
    this.site.addBuildings(this.town.buildings.slice(nb));      // PA の建物・モールなど (後から置いた建物)
    settleBuildings(this.town.buildings, this.terrain.hf);      // 建物の外壁を 敷地の いちばん低い地面まで
    lap('extras');
    const stn = this.layout.pois.find((p) => p.kind === 'station') ?? { x: 180, z: 300 };
    this.railSide = def.railSide ? def.railSide(this) : planRailSide(this.net, this.town.levels, stn, (x, z) => this.terrain.hf.sample(x, z), this.site);
    lap('railSide');
    this.farm = def.farm(this);
    lap('farm');
    this.forest = new Forest(this.net, this.terrain, this.sites, this.layout.groves, this.site);
    lap('forest');
    this.channels = new ChannelGround(this.layout, this.terrain);
    lap('channels');
    this.net.buildWalls((x, z) => this.terrain.hf.sample(x, z), [...this.town.walls, ...this.roadside.walls, ...retainingCollision(this.terrain.walls), ...this.extras.walls, ...(this.railSide?.walls ?? []), ...this.farm.walls], (x, z) => padAt(this.sites, x, z) !== null);
    lap('net');
    const graph = new TrafficGraph(this.net, def.signalized, def.signalPlan);
    this.traffic = new TrafficSim(graph, (Date.now() & 0xffff) + 1);
    lap('traffic');
    // バス停の標柱は 街灯・電柱・信号から 1.5 m 離す
    const props = [...this.town.lamps, ...this.town.poles, ...this.town.signals];
    this.busStops = planBusStops(this.net, graph, (x, z) => props.some((q) => Math.abs(q.x - x) < 1.5 && Math.abs(q.z - z) < 1.5), undefined, this.town.levels);
    lap('busStops');
    this.parked = new ParkedIndex(buildParking(this.net, graph, this.busStops, undefined, this.town.levels));
    lap('parked');
    this.traffic.attachCurb(this.parked, this.busStops);
    this.crossings = new CrossingSystem(this.town.levels);
    lap('crossings');
    this.traffic.attachCrossings(this.crossings);
    const rail = this.net.roads.find((r) => r.type === 'railway');
    this.trains = new TrainSystem(rail ? rail.s[rail.n - 1] : 0, this.railSide?.stationS, { lanes: this.railSide?.lanes });
    lap('trains');
    this.gates = def.gates(this);
    this.buildMs = Date.now() - t0;
  }

  ground(x: number, z: number, out: GroundInfo) {
    // 高さ (level) と 違う 段の トンネル・高架は 拾わない (トンネルの 真上の 地面で 地下の 道路、高架の 下の 地面で 床の 高さを 返さない)。
    // ふつうの 道路は 高さが ずれていても 拾う (置き直した 直後の 古い level でも 道路に 乗る)
    let hit = this.net.query(x, z, 4.5, this.level ?? undefined);
    if (hit && this.level !== null && hit.road.struct[hit.i] && Math.abs(hit.h - this.level) > LEVEL_SEP) hit = null;
    // 舗装の上は道路
    if (hit && hit.edge <= 0) return this.roadGround(hit, out);
    // 平らな場所 (PA・駐車場・岸壁・防波堤)
    const pad = padAt(this.sites, x, z);
    if (pad) {
      out.y = padGround(pad, x, z, this.g); out.gx = this.g.gx; out.gz = this.g.gz;
      out.mu = 1.0; out.rolling = 0; out.onRoad = true; out.water = false; out.road = pad.name;
      return out;
    }
    // 舗装の外は、路肩の帯 (1 m) か歩道の幅までを道路の続きとして扱う。トンネル・高架の上は壁の内側まで路面の高さ
    if (hit && (hit.edge <= Math.max(SCALE.verge, hit.road.sec.sidewalk) || (hit.road.struct[hit.i] && hit.edge <= 3))) return this.roadGround(hit, out);
    return this.terrainGround(x, z, out);
  }

  /** 用水路のまわり (コンクリート・管理道・土手) は その面の高さ。地形 (4 m 格子) より高い所だけ */
  private channelGround(x: number, z: number, out: GroundInfo) {
    const cy = this.channels.height(x, z, this.wet);
    if (cy === null) return false;
    const hy = this.terrain.hf.sample(x, z);
    if (cy <= hy) return false;
    const e = 0.25, f = (a: number, b: number) => Math.max(this.channels.height(a, b) ?? -Infinity, this.terrain.hf.sample(a, b));
    out.y = cy;
    out.gx = (f(x + e, z) - f(x - e, z)) / (2 * e); out.gz = (f(x, z + e) - f(x, z - e)) / (2 * e);
    const [mu, rolling] = this.wet.wet ? GROUND_MU[Ground.River] : [0.9, 0.6];
    out.mu = mu; out.rolling = rolling; out.onRoad = false; out.water = false; out.road = this.wet.wet ? '用水路' : '';
    return true;
  }

  private roadGround(hit: NonNullable<ReturnType<RoadNetwork['query']>>, out: GroundInfo) {
      const tx = hit.tx, tz = hit.tz, sw = hit.road.sec.sidewalk;
      const walk = hit.edge > 0.05 && sw > 0;                 // 歩道 (縁石 15 cm の上)
      out.y = hit.h + (walk ? SCALE.curb : 0);
      out.gx = hit.grade * tx - hit.bank * tz;
      out.gz = hit.grade * tz + hit.bank * tx;
      const rail = hit.road.type === 'railway';
      out.onRoad = hit.edge <= 0.1 && !rail;
      out.mu = rail ? 0.75 : out.onRoad || walk ? 1.05 : 0.8; out.rolling = rail ? 3 : out.onRoad || walk ? 0 : 1.5;
      out.water = false; out.road = walk ? hit.road.name + ' (歩道)' : hit.road.name;
      return out;
  }

  private terrainGround(x: number, z: number, out: GroundInfo) {
    if (this.channelGround(x, z, out)) return out;
    const hf = this.terrain.hf;
    out.y = hf.sample(x, z);
    hf.gradient(x, z, this.g); out.gx = this.g.gx; out.gz = this.g.gz;
    const i = Math.round((x - hf.x0) / hf.step), j = Math.round((z - hf.z0) / hf.step);
    const k = Math.min(hf.nx - 1, Math.max(0, i)) + Math.min(hf.nz - 1, Math.max(0, j)) * hf.nx;
    const [mu, rolling] = GROUND_MU[this.terrain.kind[k]] ?? GROUND_MU[Ground.Grass];
    out.mu = mu; out.rolling = rolling; out.onRoad = false;
    out.water = out.y < -0.4; out.road = '';
    return out;
  }

  collide(car: Car) {
    let hit = 0;
    const y = this.level;
    this.net.wallsAt(car.x, car.z, (w) => {
      if (y !== null && w.y0 !== undefined && (y < w.y0 || y > w.y1!)) return;      // 立体交差の上や下の壁
      hit = Math.max(hit, car.collideSegment(w.ax, w.az, w.bx, w.bz));
    });
    // 動かない箱 (駐車場の車・ボラード)
    this.boxes.near(car.x, car.z, (b) => {
      if (y !== null && Math.abs(y - b.y) > 3) return;
      hit = Math.max(hit, car.collideBox(b.x, b.z, b.ux, b.uz, b.hl, b.hw, 0, 0));
    });
    // 木の幹 (0.8 m 角の柱)
    if (this.forest.solidOn) this.forest.solidNear(car.x, car.z, 6, (tx, ty, tz, th) => {
      if (y !== null && (y < ty - 2 || y > ty + th)) return;
      hit = Math.max(hit, car.collideBox(tx, tz, 1, 0, TRUNK_HALF, TRUNK_HALF, 0, 0));
    });
    // ほかの車 (動いている箱)
    for (const a of this.traffic.agents) {
      const dx = a.x - car.x, dz = a.z - car.z;
      if (dx * dx + dz * dz > 576 || (y !== null && Math.abs(a.y - y) > 2.5)) continue;
      agentBoxes(a, (bx, bz, hd, hl, hw) => {
        if ((bx - car.x) ** 2 + (bz - car.z) ** 2 > (hl + 5) ** 2) return;
        const fx = -Math.sin(hd), fz = -Math.cos(hd);
        const h = car.collideBox(bx, bz, fx, fz, hl, hw, fx * a.v, fz * a.v);
        if (h > 0) { hit = Math.max(hit, h); if (h > 1.2) this.traffic.bump(a); }
      });
    }
    // 遮断かん (ほぼ下りている間): 細い壁。強く当たると 跳ね返されて かんが折れる (踏切が開くと直る)
    for (const g of this.crossings.gates) {
      const lc = g.lc;
      if (g.arm < 0.8 || (lc.x - car.x) ** 2 + (lc.z - car.z) ** 2 > 900 || (y !== null && Math.abs(lc.y - y) > 3)) continue;
      lc.posts.forEach((p, k) => {
        if ((g.broken >> k) & 1) return;
        const [ax, az, bx, bz] = CrossingSystem.armLine(p);
        const h = car.collideSegment(ax, az, bx, bz);
        if (h > 0) { hit = Math.max(hit, h); if (h > 2.5) { g.broken |= 1 << k; this.barrierHits++; } }
      });
    }
    // 電車 (動いている大きな箱 4 両)。当たったら 線路の外へ強くはじき飛ばす
    const rail = this.railSide?.rail;
    if (rail) for (const t of this.trains.trains) {
      for (let k = 0; k < TCAR.consists; k++) {
        const sk = t.head - t.dir * (k + 0.5) * TCAR.pitch, f = railFrame(rail, sk), off = trainLat(t, sk);
        const cx = f.x - f.tz * off, cz = f.z + f.tx * off;
        if ((cx - car.x) ** 2 + (cz - car.z) ** 2 > 225 + 100 || (y !== null && Math.abs(rail.h[f.i] - y) > 3)) continue;
        const ux = f.tx * t.dir, uz = f.tz * t.dir;
        const h = car.collideBox(cx, cz, ux, uz, TCAR.body / 2, TCAR.width / 2, ux * t.v, uz * t.v);
        if (h <= 0) continue;
        hit = Math.max(hit, h + 6);
        if (!this.trainHit) {
          // 線路の横 (どちら側にいるか) へ 強く押し出し、電車の進む向きへも引きずる。車はくるりと回る
          const side = Math.sign((car.x - cx) * -f.tz + (car.z - cz) * f.tx) || 1, nx = -f.tz * side, nz = f.tx * side;
          const kick = 7 + t.v * 0.45;
          car.vx += nx * kick + ux * t.v * 0.6; car.vz += nz * kick + uz * t.v * 0.6;
          car.omega += (side * t.dir > 0 ? -1 : 1) * (2.5 + t.v * 0.12);
          const g = this.crossings.nearest(car.x, car.z);
          const rs = g ? (car.x - g.gate.lc.x) * g.gate.lc.tx + (car.z - g.gate.lc.z) * g.gate.lc.tz : 0;
          this.trainHit = { at: this.crossings.time, gate: g ? g.gate.lc.id : -1, side: rs >= 0 ? 1 : -1 };
        }
      }
    }
    // 路上駐車 (動かない箱)
    this.parked.near(car.x, car.z, 8, (c) => {
      if (y !== null && Math.abs(c.y - y) > 2.5) return;
      const dx = c.x - car.x, dz = c.z - car.z;
      if (dx * dx + dz * dz > 100) return;
      const fx = -Math.sin(c.heading), fz = -Math.cos(c.heading), [L, W] = KIND_SIZE[c.kind];
      hit = Math.max(hit, car.collideBox(c.x, c.z, fx, fz, L / 2, W / 2, 0, 0));
    });
    return hit;
  }

  /** 電車にぶつかった後: 踏切 (id) の、元いた側 (side: 道路の +s 側 = 1) の 停止線の 12 m 手前に 踏切を向けて置く */
  respawnBeforeCrossing(id: number, side: number): Pose | null {
    const lc = this.town.levels[id];
    if (!lc) return null;
    const dir = side > 0 ? -1 : 1, st = lc.stop.find((q) => q.dir === dir)!, r = lc.road;
    const p = lanePose(r, st.s - dir * 12, dir);
    this.level = p.y;
    return p;
  }

  start(): Pose { const s = this.layout.start; return this.respawn(s.x, s.z, s.heading); }

  setLevel(y: number | null) { this.level = y; }

  respawn(x: number, z: number, heading: number): Pose {
    const nr = this.net.nearest(x, z, this.level ?? undefined), r = nr.r, i = Math.min(nr.i, r.n - 2), t = nr.t;
    this.level = r.h[i] + (r.h[i + 1] - r.h[i]) * t;
    const cx = r.x[i] + (r.x[i + 1] - r.x[i]) * t, cz = r.z[i] + (r.z[i + 1] - r.z[i]) * t;
    let dx = r.tx[i], dz = r.tz[i];
    const fx = -Math.sin(heading), fz = -Math.cos(heading);
    if (dx * fx + dz * fz < 0) { dx = -dx; dz = -dz; }
    // 左側通行: 進行方向の左端の車線へ
    const s = r.sec, off = s.oneWay ? 0 : s.median / 2 + s.innerShoulder + (s.lanesPerSide - 0.5) * s.laneWidth;
    if (s.oneWay) { dx = r.tx[i]; dz = r.tz[i]; }          // 一方通行 (ランプ) は道路の向きへ
    return { x: cx + dz * off, z: cz - dx * off, heading: Math.atan2(-dx, -dz) };
  }
}
