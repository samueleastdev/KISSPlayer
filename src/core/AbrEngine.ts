import { Representation } from './types';
import { Logger } from '../utils/Logger';

export class ThroughputEstimator {
    private samples: number[] = [];
    private maxSamples = 20;

    report(bytes: number, seconds: number) {
        if (seconds <= 0) return;

        const mbps = (bytes * 8) / 1_000_000 / seconds;
        this.samples.push(mbps);

        if (this.samples.length > this.maxSamples) {
            this.samples.shift();
        }
    }

    getBandwidthMbps(): number {
        if (this.samples.length === 0) return 0;

        let weight = 1;
        let totalWeight = 0;
        let sum = 0;

        for (let i = this.samples.length - 1; i >= 0; i--) {
            sum += this.samples[i] * weight;
            totalWeight += weight;
            weight *= 0.75;
        }

        return sum / totalWeight;
    }
}

export class AbrEngine {
    private reps: Representation[];
    private est: ThroughputEstimator;
    private currentIndex = 0;

    private upswitchBuffer = 12;
    private downswitchBuffer = 6;
    private safetyFactor = 1.5;
    private downSafety = 1.15;

    private lastMbps = 0;

    private log = new Logger('ABR', 'orange');

    constructor(reps: Representation[]) {
        this.reps = reps.sort((a, b) => a.bandwidth - b.bandwidth);
        this.est = new ThroughputEstimator();

        this.log.info('Constructed. Reps sorted by bandwidth');
        this.log.table(
            this.reps.map((r, i) => ({
                index: i,
                id: r.id,
                bandwidthMbps: (r.bandwidth / 1e6).toFixed(2),
            })),
            'Reps'
        );
    }

    reportDownload(bytes: number, seconds: number) {
        this.est.report(bytes, seconds);
    }

    getLastMbps() {
        return this.lastMbps;
    }

    chooseRep(bufferAhead: number): Representation {
        const bw = this.est.getBandwidthMbps();
        this.lastMbps = bw;

        const current = this.reps[this.currentIndex];
        const curReq = current.bandwidth / 1024 / 1024;

        this.log.warn('========== ABR DECISION ==========');
        this.log.info('bufferAhead', bufferAhead.toFixed(2));
        this.log.info('throughput est', bw.toFixed(2), 'Mbps');
        this.log.info('current rep', current.id, (current.bandwidth / 1e6).toFixed(2), 'Mbps');
        this.log.info('required for current', curReq.toFixed(2), 'Mbps');

        const downCond1 = bufferAhead < this.downswitchBuffer;
        const downCond2 = bw < curReq / this.downSafety;

        this.log.info('downCond1 buffer < threshold', downCond1);
        this.log.info('downCond2 throughput < safe limit', downCond2);

        if (downCond1 || downCond2) {
            this.log.warn('DOWN trigger');

            for (let i = this.currentIndex - 1; i >= 0; i--) {
                const rep = this.reps[i];
                const req = rep.bandwidth / 1024 / 1024;

                this.log.info('testing LOWER', 'idx', i, 'id', rep.id, 'req', req.toFixed(2));

                if (bw >= req / this.downSafety) {
                    this.log.warn('SELECT DOWNREP', rep.id);
                    this.currentIndex = i;
                    return rep;
                }
            }

            this.log.warn('Stayed on current. No lower safe rep');
        }

        // UP
        if (bufferAhead >= this.upswitchBuffer) {
            this.log.warn('UP candidate because bufferAhead is high');

            for (let i = this.reps.length - 1; i > this.currentIndex; i--) {
                const rep = this.reps[i];
                const req = rep.bandwidth / 1024 / 1024;
                const ok = bw >= req * this.safetyFactor;

                this.log.info(
                    'testing UPPER',
                    'idx',
                    i,
                    'id',
                    rep.id,
                    'required',
                    req.toFixed(2),
                    'safetyOK',
                    ok
                );

                if (ok) {
                    this.log.warn('SELECT UPREP', rep.id);
                    this.currentIndex = i;
                    return rep;
                }
            }

            this.log.warn('No upper rep satisfied throughput');
        }

        this.log.info('Stay on current', current.id);
        return current;
    }

    public updateRepresentations(newReps: Representation[]) {
        // Replace representation list and sort
        this.reps = newReps.slice().sort((a, b) => a.bandwidth - b.bandwidth);

        // Ensure currentIndex is still in range
        if (this.currentIndex >= this.reps.length) {
            this.currentIndex = this.reps.length - 1;
        }
        if (this.currentIndex < 0) {
            this.currentIndex = 0;
        }

        // Try to keep same representation (match by ID)
        const current = this.reps[this.currentIndex];
        const matchIdx = this.reps.findIndex((r) => r.id === current.id);

        if (matchIdx !== -1) {
            this.currentIndex = matchIdx;
        }

        this.log.info(
            '[ABR] Updated rep list after manifest refresh. Current index=',
            this.currentIndex
        );
    }
}
