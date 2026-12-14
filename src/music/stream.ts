import http from 'node:http';
import { config } from '../config.js';
import { logger } from '../logger.js';

const MAX_BUFFERED_BYTES = 1024 * 1024;

interface Listener {
  res: http.ServerResponse;
  startedAt: number;
  bytes: number;
  cleaned: boolean;
}

/**
 * MP3 stream server. FFmpeg writes MP3 to {@link write}; every connected listener gets
 * the bytes. IMVU's room radio plays this URL (MP3 only), so this is the bridge from
 * the bot's playback engine to audio that visitors actually hear.
 */
export class Mp3StreamServer {
  private server: http.Server | null = null;
  private readonly listeners = new Set<Listener>();
  private prebuffer: Buffer[] = [];
  private prebufferBytes = 0;
  private startedAt: string | null = null;
  private bytesWritten = 0;
  private lastChunkAt: string | null = null;
  private shared = false;
  private readonly maxPrebuffer = 64 * 1024;

  readonly token = config.music.streamToken;

  streamPath(): string {
    return this.token ? `/stream/${this.token}.mp3` : '/stream/audio.mp3';
  }

  localUrl(): string {
    const port = config.music.sharedPort ? config.port : config.music.streamPort;
    const host = config.publicBaseUrl || `http://127.0.0.1:${port}`;
    return `${host}${this.streamPath()}`;
  }

  /** URL that IMVU visitors can reach. Requires a public HTTPS origin. */
  publicUrl(): string {
    const base = config.music.publicStreamUrl || '';
    if (base) {
      if (base.endsWith('.mp3')) return base;
      return `${base}${this.streamPath()}`;
    }
    return this.localUrl();
  }

  async start(): Promise<void> {
    if (this.server || this.shared) return;
    if (config.music.sharedPort) {
      // The dashboard HTTP server serves this path; no second port is opened.
      this.shared = true;
      this.startedAt = new Date().toISOString();
      logger.info('stream', 'MP3 stream served on the dashboard port', {
        port: config.port,
        path: this.streamPath(),
        publicUrl: this.publicUrl(),
      });
      return;
    }
    this.server = http.createServer((req, res) => this.handle(req, res));
    await new Promise<void>((resolve, reject) => {
      this.server?.once('error', reject);
      this.server?.listen(config.music.streamPort, config.host, () => resolve());
    });
    this.startedAt = new Date().toISOString();
    logger.info('stream', 'MP3 stream server listening', {
      port: config.music.streamPort,
      path: this.streamPath(),
      publicUrl: this.publicUrl(),
    });
  }

  /** Serve one stream request. Called by the web server when the stream shares its port. */
  handle(req: http.IncomingMessage, res: http.ServerResponse): void {
    const url = new URL(req.url || '/', 'http://localhost');
    if (url.pathname === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          ok: true,
          listeners: this.listeners.size,
          bytesWritten: this.bytesWritten,
          startedAt: this.startedAt,
        }),
      );
      return;
    }
    if (url.pathname !== this.streamPath()) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not found');
      return;
    }

    res.writeHead(200, {
      'Content-Type': 'audio/mpeg',
      'Cache-Control': 'no-cache, no-store, must-revalidate',
      Pragma: 'no-cache',
      Connection: 'close',
      'Access-Control-Allow-Origin': '*',
      'icy-name': 'IMVU Room Assistant',
      'icy-genre': 'Various',
      'icy-br': '128',
    });

    // Send the current MP3 frame buffer so new listeners start immediately.
    try {
      for (const chunk of this.prebuffer) res.write(chunk);
    } catch (error) {
      res.destroy();
      logger.warn('stream', 'Could not send prebuffer to listener', { message: error instanceof Error ? error.message : String(error) });
      return;
    }
    const listener: Listener = { res, startedAt: Date.now(), bytes: 0, cleaned: false };
    this.listeners.add(listener);
    logger.info('stream', 'Listener connected', { listeners: this.listeners.size, ip: req.socket.remoteAddress });

    const cleanup = () => {
      if (listener.cleaned) return;
      listener.cleaned = true;
      this.listeners.delete(listener);
      logger.info('stream', 'Listener disconnected', { listeners: this.listeners.size });
    };

    res.on('close', cleanup);
    req.on('aborted', cleanup);

    if (req.aborted) cleanup();
  }

  write(chunk: Buffer): void {
    if (chunk.length === 0) return;
    this.bytesWritten += chunk.length;
    this.lastChunkAt = new Date().toISOString();
    this.prebuffer.push(chunk);
    this.prebufferBytes += chunk.length;
    while (this.prebufferBytes > this.maxPrebuffer && this.prebuffer.length > 1) {
      const removed = this.prebuffer.shift();
      if (removed) this.prebufferBytes -= removed.length;
    }
    for (const listener of [...this.listeners]) {
      if (listener.cleaned || listener.res.destroyed || listener.res.writableEnded) {
        if (!listener.cleaned) {
          listener.cleaned = true;
          this.listeners.delete(listener);
        }
        continue;
      }
      if (listener.res.writableLength > MAX_BUFFERED_BYTES) {
        listener.cleaned = true;
        this.listeners.delete(listener);
        try {
          listener.res.destroy();
        } catch {
          // Ignore destroyed-response errors.
        }
        logger.warn('stream', 'Listener disconnected for slow consumption', { listeners: this.listeners.size });
        continue;
      }
      listener.bytes += chunk.length;
      const ok = listener.res.write(chunk);
      if (!ok) {
        // Backpressure: Node will emit 'drain' when the buffer empties.
        listener.res.once('drain', () => {
          logger.debug('stream', 'Listener drained', { listeners: this.listeners.size });
        });
      }
    }
  }

  get listenerCount(): number {
    return this.listeners.size;
  }

  get listening(): boolean {
    return this.server !== null || this.shared;
  }

  status(): Record<string, unknown> {
    return {
      listening: this.listening,
      listeners: this.listenerCount,
      port: config.music.sharedPort ? config.port : config.music.streamPort,
      sharedPort: config.music.sharedPort,
      path: this.streamPath(),
      localUrl: this.localUrl(),
      publicUrl: this.publicUrl(),
      publicUrlConfigured: Boolean(config.music.publicStreamUrl),
      bytesWritten: this.bytesWritten,
      startedAt: this.startedAt,
      lastAudioChunkAt: this.lastChunkAt,
    };
  }

  async stop(): Promise<void> {
    for (const listener of this.listeners) {
      if (!listener.cleaned) {
        listener.cleaned = true;
        try {
          listener.res.end();
        } catch {
          // Ignore cleanup errors.
        }
      }
    }
    this.listeners.clear();
    if (this.server) {
      await new Promise<void>((resolve) => this.server?.close(() => resolve()));
      this.server = null;
    }
    this.shared = false;
  }
}
