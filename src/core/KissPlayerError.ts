export enum ErrorCategory {
    MSE = 'MSE',
    PLAYBACK = 'PLAYBACK',
    DRM = 'DRM',
    ADAPTATION = 'ADAPTATION',
    TRACKER = 'TRACKER',
    NETWORK = 'NETWORK',
    UNKNOWN = 'UNKNOWN',
}

export interface KissPlayerError {
    category: ErrorCategory;
    code?: string;
    message: string;
    fatal?: boolean;
    data?: any;
}
