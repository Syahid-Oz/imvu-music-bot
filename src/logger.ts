import { EventEmitter } from 'node:events';

type Level = 'debug' | 'info' | 'warn' | 'error';

const order: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };

export interface LogRecord {
  ts: string;
  level: Level;
  scope: string;
  message: string;
  meta?: Record<string, unknown>;
}

export interface ScopedLogger {
  debug(message: string, meta?: Record<string, unknown>): void;
  info(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
  error(message: string, meta?: Record<string, unknown>): void;
}

class Logger extends EventEmitter {
  level: Level = 'info';
  consoleEnabled = true;

  setLevel(level: string): void {
    if (level in order) this.level = level as Level;
  }

  private write(level: Level, scope: string, message: string, meta?: Record<string, unknown>): void {
    if (order[level] < order[this.level]) return;
    const record: LogRecord = { ts: new Date().toISOString(), level, scope, message, meta };
    if (this.consoleEnabled) {
      const line = `${record.ts} ${level.toUpperCase().padEnd(5)} [${scope}] ${message}`;
      if (level === 'error') console.error(line, meta && Object.keys(meta).length ? meta : '');
      else if (level === 'warn') console.warn(line, meta && Object.keys(meta).length ? meta : '');
      else console.log(line, meta && Object.keys(meta).length ? meta : '');
    }
    this.emit('record', record);
  }

  debug(scope: string, message: string, meta?: Record<string, unknown>): void {
    this.write('debug', scope, message, meta);
  }
  info(scope: string, message: string, meta?: Record<string, unknown>): void {
    this.write('info', scope, message, meta);
  }
  warn(scope: string, message: string, meta?: Record<string, unknown>): void {
    this.write('warn', scope, message, meta);
  }
  error(scope: string, message: string, meta?: Record<string, unknown>): void {
    this.write('error', scope, message, meta);
  }

  child(scope: string): ScopedLogger {
    return {
      debug: (m: string, meta?: Record<string, unknown>) => this.debug(scope, m, meta),
      info: (m: string, meta?: Record<string, unknown>) => this.info(scope, m, meta),
      warn: (m: string, meta?: Record<string, unknown>) => this.warn(scope, m, meta),
      error: (m: string, meta?: Record<string, unknown>) => this.error(scope, m, meta),
    };
  }

  /** Serialize an error for structured logs. */
  static err(error: unknown): Record<string, unknown> {
    if (error instanceof Error) return { name: error.name, message: error.message, stack: error.stack };
    return { message: String(error) };
  }
}

export const logger = new Logger();
export type { Logger };
