/** 既存の周回サーキット (平坦) を Stage として包む */
import { Track } from '../track';
import type { Car } from '../car';
import type { GroundInfo, Pose, Stage } from './stage';

export class CircuitStage implements Stage {
  readonly kind = 'circuit' as const;
  constructor(readonly track: Track) {}
  ground(x: number, z: number, out: GroundInfo) {
    const q = this.track.query(x, z);
    const on = Math.abs(q.offset) < this.track.width / 2 + 0.1;
    out.y = 0; out.gx = 0; out.gz = 0; out.water = false; out.onRoad = on; out.road = '';
    out.mu = on ? 1.1 : 0.7; out.rolling = on ? 0 : 2.5;
    return out;
  }
  collide(car: Car) {
    const q = this.track.query(car.x, car.z);
    return car.collideRail(q.cx, q.cz, -q.tz, q.tx, this.track.railOffset - 0.12);
  }
  start(): Pose { return this.track.startPose(3); }
  respawn(x: number, z: number): Pose {
    const q = this.track.query(x, z, false);
    const c = this.track.pts[q.index], t = this.track.tan[q.index];
    return { x: c.x, z: c.z, heading: Math.atan2(-t.x, -t.z) };
  }
}
