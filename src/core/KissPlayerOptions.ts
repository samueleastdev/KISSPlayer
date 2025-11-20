export interface KissPlayerOptions {
  logLevel?: 'none' | 'error' | 'warn' | 'info';
  bufferStrategy?: {
    vod?: string;
    live?: string;
  };
}
