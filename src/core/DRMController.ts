import { Logger } from '../utils/Logger';

export class DRMController {
    private video: HTMLVideoElement;
    private licenseServer: string;
    private headers: Record<string, string>;
    private reps: { codecs: string }[] = [];

    private mediaKeys: MediaKeys | null = null;
    private session: MediaKeySession | null = null;

    private log = new Logger('DRM', 'purple');

    constructor(
        video: HTMLVideoElement,
        licenseServer: string,
        headers: Record<string, string> = {},
        reps: { codecs: string }[] = []
    ) {
        this.video = video;
        this.licenseServer = licenseServer;
        this.headers = headers;
        this.reps = reps;
    }

    async initWidevine(initDataType: string, initData: ArrayBuffer) {
        this.log.info('initWidevine start');
        this.log.info('initDataType:', initDataType);
        this.log.info('initData length:', initData.byteLength);

        const keySystem = 'com.widevine.alpha';

        const config: MediaKeySystemConfiguration[] = [
            {
                initDataTypes: ['cenc'],
                audioCapabilities: [{ contentType: 'audio/mp4; codecs="mp4a.40.2"' }],
                videoCapabilities: this.reps.map((r) => ({
                    contentType: `video/mp4; codecs="${r.codecs}"`,
                })),
                persistentState: 'optional',
                distinctiveIdentifier: 'optional',
                sessionTypes: ['temporary'],
            },
        ];

        try {
            this.log.info('requestMediaKeySystemAccess...');
            const access = await navigator.requestMediaKeySystemAccess(keySystem, config);

            this.log.info('MediaKeySystemAccess granted:', access);

            this.mediaKeys = await access.createMediaKeys();
            this.log.info('mediaKeys created');

            await this.video.setMediaKeys(this.mediaKeys);
            this.log.info('setMediaKeys OK');

            this.session = this.mediaKeys.createSession();
            this.log.info('session created:', this.session.sessionId);

            this.session.addEventListener('message', (evt) => {
                this.log.info('onMessage event. Size:', evt.message.byteLength);
                this.onMessage(evt.message);
            });

            this.session.addEventListener('keystatuseschange', () => {
                if (!this.session) return;

                const statuses: any[] = [];
                this.session.keyStatuses.forEach((status, keyId) => {
                    statuses.push({ keyId, status });
                });

                this.log.info('keystatuseschange:', statuses);
            });

            this.session.addEventListener('error', (err: any) => {
                this.log.error('session error:', err);
            });

            this.log.info('calling generateRequest...');
            await this.session.generateRequest(initDataType, initData);
            this.log.info('generateRequest OK');
        } catch (err) {
            this.log.error('ERROR in initWidevine:', err);
        }
    }

    private async onMessage(message: ArrayBuffer) {
        this.log.info('onMessage challenge. Size:', message.byteLength);
        this.log.info('Sending license request to:', this.licenseServer);

        try {
            const res = await fetch(this.licenseServer, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/octet-stream',
                    ...this.headers,
                },
                body: message,
            });

            this.log.info('license server response status:', res.status);

            if (!res.ok) {
                this.log.error('License server error:', res.status, await res.text());
                return;
            }

            const license = await res.arrayBuffer();
            this.log.info('license received. Size:', license.byteLength);

            if (!this.session) {
                this.log.error('No session for updating license');
                return;
            }

            this.log.info('Calling session.update...');
            await this.session.update(license);
            this.log.info('session.update OK');
        } catch (err) {
            this.log.error('ERROR in onMessage:', err);
        }
    }
}
