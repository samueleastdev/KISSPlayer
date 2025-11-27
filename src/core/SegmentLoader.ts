import { BufferMonitor } from './BufferMonitor';
import { AbrEngine } from './AbrEngine';
import { BufferManager } from '../buffer/BufferManager';
import { EventEmitter } from './EventEmitter';
import { IAbrTracker } from './TrackerInterfaces';
import { Logger } from '../utils/Logger';

interface SegmentLoaderParams {
    bufferMonitor: BufferMonitor;
    abrEngine: AbrEngine;
    mse: BufferManager;
    tracker: IAbrTracker;
}

export class SegmentLoader extends EventEmitter {
    private bufferMonitor: BufferMonitor;
    private abrEngine: AbrEngine;
    private mse: BufferManager;
    private tracker: IAbrTracker;

    private maxBuffer = 20;
    private minBuffer = 10;
    private fetching = false;
    private stopped = false;

    private log = new Logger('SegmentLoader', 'green');

    constructor(params: SegmentLoaderParams) {
        super();
        this.bufferMonitor = params.bufferMonitor;
        this.abrEngine = params.abrEngine;
        this.mse = params.mse;
        this.tracker = params.tracker;

        this.log.info('Constructed');
    }

    start() {
        this.stopped = false;
        this.bufferMonitor.on('buffer-update', (ahead: number) => {
            if (!this.stopped) this.handleBufferUpdate(ahead);
        });
        this.bufferMonitor.start();
    }

    private handleBufferUpdate(ahead: number) {
        this.log.info(
            'handleBufferUpdate',
            'ahead =',
            ahead.toFixed(2),
            'fetching =',
            this.fetching
        );

        if (this.fetching) {
            this.log.warn('Skip update. fetching is true');
            return;
        }

        if (ahead < this.minBuffer) {
            this.log.warn('Buffer low. Trigger fetchNext()');
            this.fetchNext();
            return;
        }

        if (ahead < this.maxBuffer) {
            this.log.info('Buffer below max. Trigger fetchNext()');
            this.fetchNext();
            return;
        }

        this.log.info('Above maxBuffer. Idle');
    }

    private async fetchNext() {
        this.fetching = true;
        this.log.warn('========== SEGMENT FETCH ==========');

        const bufferAhead = this.bufferMonitor.getBufferAhead();
        this.log.info('bufferAhead =', bufferAhead.toFixed(2));

        const chosenRep = this.abrEngine.chooseRep(bufferAhead);
        const currentRep = this.tracker.getCurrentRep();

        this.log.info('CurrentRep', currentRep.id, (currentRep.bandwidth / 1e6).toFixed(2), 'Mbps');
        this.log.info('ChosenRep', chosenRep.id, (chosenRep.bandwidth / 1e6).toFixed(2), 'Mbps');

        if (chosenRep.id !== currentRep.id) {
            this.log.warn('ABR SWITCH TRIGGERED. Emit switch-rep');
            this.emit('switch-rep', chosenRep);
            this.fetching = false;
            return;
        }

        this.log.info('No ABR switch. Fetching next segments.');

        const segs = this.tracker.getNextSegments(1);

        if (!segs || segs.length === 0) {
            this.log.warn('Tracker returned no segments.');
            this.fetching = false;
            return;
        }

        this.log.info('Segments to fetch:', segs.length);

        for (const seg of segs) {
            this.log.info('Fetching:', seg.type, seg.url);

            const t0 = performance.now();
            const res = await fetch(seg.url);
            const data = await res.arrayBuffer();

            let dt = (performance.now() - t0) / 1000;

            // floor to avoid dt=0 which kills throughput
            if (dt < 0.05) dt = 0.05;

            this.log.info('Fetch OK', 'size =', data.byteLength, 'time =', dt.toFixed(3), 's');

            this.abrEngine.reportDownload(data.byteLength, dt);

            this.log.info('Appending to SourceBuffer:', seg.type);
            await this.mse.append(data, seg.type);
        }

        this.log.info('Done fetching segments.');
        this.fetching = false;
    }

    stop() {
        this.stopped = true;
        this.fetching = false;
        this.bufferMonitor.stop();
    }
}
