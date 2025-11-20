import { Representation } from './types';
import { ThroughputEstimator } from './ThroughputEstimator';
import { Logger } from '../utils/Logger';
import { EventEmitter } from './EventEmitter';

export interface AbrDecision {
  rep: Representation;
  reason: string;
}

export class AbrController {
  private estimator = new ThroughputEstimator();
  private safety = 0.85;

  private events = new EventEmitter();
  private log = new Logger('ABR', 'dodgerblue');

  on(event: string, fn: Function) {
    this.events.on(event, fn);
  }

  reportDownload(bytes: number, seconds: number) {
    this.log.info('download:', bytes, 'bytes in', seconds.toFixed(3), 'sec');
    this.estimator.report(bytes, seconds);

    this.events.emit('download', { bytes, seconds });
  }

  chooseRepresentation(reps: Representation[], current: Representation): AbrDecision {
    const est = this.estimator.getEstimate();

    if (!est) {
      const decision = { rep: current, reason: 'no_estimate_yet' };
      this.events.emit('decision', decision);
      return decision;
    }

    const safe = est * this.safety;
    this.log.info('estimated throughput:', est.toFixed(0), 'safe:', safe.toFixed(0));

    const sorted = reps.slice().sort((a, b) => a.bandwidth - b.bandwidth);

    let chosen = sorted[0];
    for (const rep of sorted) {
      if (rep.bandwidth < safe) chosen = rep;
    }

    const decision = {
      rep: chosen,
      reason:
        chosen.id !== current.id
          ? 'throughput_' + (chosen.bandwidth > current.bandwidth ? 'up' : 'down')
          : 'stay',
    };

    this.events.emit('decision', decision);

    return decision;
  }
}
