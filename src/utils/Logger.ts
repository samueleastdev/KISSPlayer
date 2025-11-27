export type LogLevel = 'none' | 'error' | 'warn' | 'info';

export class Logger {
  private prefix: string;
  private color: string;
  private static globalLevel: LogLevel = 'info';
  private localLevel: LogLevel | null = null;

  constructor(prefix: string, color: string = 'white') {
    this.prefix = prefix;
    this.color = color;
  }

  static setGlobalLevel(level: LogLevel) {
    Logger.globalLevel = level;
  }

  setDebugLevel(level: LogLevel) {
    this.localLevel = level;
  }

  private get level(): LogLevel {
    return this.localLevel !== null ? this.localLevel : Logger.globalLevel;
  }

  private style() {
    return `color:${this.color}; font-weight:bold;`;
  }

  private shouldLog(type: LogLevel): boolean {
    const order = { none: 0, error: 1, warn: 2, info: 3 };
    return order[type] <= order[this.level];
  }

  info(...msg: any[]) {
    if (!this.shouldLog('info')) return;
    console.log(`%c[${this.prefix}]`, this.style(), ...msg);
  }

  warn(...msg: any[]) {
    if (!this.shouldLog('warn')) return;
    console.warn(`%c[${this.prefix}]`, this.style(), ...msg);
  }

  error(...msg: any[]) {
    if (!this.shouldLog('error')) return;
    console.error(`%c[${this.prefix}]`, this.style(), ...msg);
  }

  // New: Print neat aligned colvumns
  table(data: any, title: string = 'TABLE') {
    if (!this.shouldLog('info')) return;

    console.log(`%c[${this.prefix}] ${title}`, this.style());
    console.table(data);
  }

  // alias
  columns(data: any) {
    this.table(data);
  }
}
