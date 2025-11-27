export interface KissPlayerOptions {
    logLevel?: 'none' | 'error' | 'warn' | 'info';
    drm?: {
        widevine?: {
            licenseServer: string;
            headers?: Record<string, string>;
        };
        playready?: {
            licenseServer: string;
            headers?: Record<string, string>;
        };
    };
}
