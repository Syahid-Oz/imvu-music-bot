import { EventEmitter } from 'node:events';
import { spawn, type ChildProcess } from 'node:child_process';
import { config } from '../config.js';
import { logger } from '../logger.js';
import { settings } from '../settings.js';
import { MusicRepo, type QueueRow } from '../db/repositories.js';
import { resolveTrack, type ResolvedTrack } from './resolver.js';
import { ensureYtDlp, ytdlpExtraArgs } from '../tools/ytdlp.js';
import { Mp3StreamServer } from './stream.js';

export type PlayerState = 'idle' | 'loading' | 'playing' | 'paused' | 'error';
export type RepeatMode = 'off' | 'one' | 'all';

export interface NowPlaying {
  state: PlayerState;
  track: {
    id: number | null;
    title: string;
    artist: string | null;
    durationMs: number | null;
    thumbnail: string | null;
    requestedBy: string | null;
    isLive: boolean;
  } | null;
  positionMs: number;
  progress: number;
  durationMs: number | null;
  volume: number;
  repeat: RepeatMode;
  shuffle: boolean;
  queueLength: number;
  maxQueue: number;
  stream: ReturnType<Mp3StreamServer['status']>;
  pipeline: string | null;
  lastError: string | null;
  startedAt: string | null;
}

interface PlayerEvents {
  status: [];
  track: [QueueRow | null];
  error: [string];
  end: [];
}

const FFMPEG_MP3_ARGS = [
  '-hide_banner',
  '-loglevel',
  'error',
  '-f',
  'mp3',
  '-b:a',
  '128k',
  '-ar',
  '44100',
  '-ac',
  '2',
  '-flush_packets',
  '1',
  '-id3v2_version',
  '0',
];

export class MusicPlayer extends EventEmitter<PlayerEvents> {
  private readonly repo = new MusicRepo();
  readonly stream = new Mp3StreamServer();
  /** Pending songs allowed. The oldest song is removed when the queue is full. */
  readonly maxQueue = config.music.maxQueue;

  state: PlayerState = 'idle';
  current: QueueRow | null = null;
  volume = settings.musicVolume();
  repeat: RepeatMode = 'off';
  shuffle = false;
  lastError: string | null = null;
  startedAt: string | null = null;
  pipelineDescription: string | null = null;

  private children: ChildProcess[] = [];
  private transcoder: ChildProcess | null = null;
  private progressUs = 0;
  private baseOffsetMs = 0;
  private wallStartedAt = 0;
  private pausedOffsetMs = 0;
  private history: QueueRow[] = [];
  private advancing = false;
  private stopRequested = false;
  /** Increments on every start/stop so late child-process events cannot advance playback. */
  private runId = 0;
  private progressTimer: NodeJS.Timeout | null = null;
  private persistTimer: NodeJS.Timeout | null = null;

  async init(): Promise<void> {
    this.trimQueue();
    if (settings.musicEnabled()) {
      try {
        await this.stream.start();
      } catch (error) {
        this.lastError = error instanceof Error ? error.message : String(error);
        logger.error('music', 'Stream server failed to start', { message: this.lastError });
      }
    }
    const saved = this.repo.state();
    this.volume = saved.volume;
    this.repeat = (saved.repeat_mode as RepeatMode) || 'off';
    this.shuffle = Boolean(saved.shuffle);

    this.progressTimer = setInterval(() => this.emit('status'), 1_000);
    this.persistTimer = setInterval(() => this.persist(), 10_000);

    if (saved.was_playing && saved.current_item_id) {
      const item = this.repo.get(saved.current_item_id);
      if (item) {
        this.current = item;
        logger.info('music', 'Restoring playback after restart', { title: item.title, offsetMs: saved.offset_ms });
        await this.startItem(item, saved.offset_ms);
      }
    }
  }

  nowPlaying(): NowPlaying {
    const positionMs = this.positionMs();
    const duration = this.current?.duration_ms ?? null;
    return {
      state: this.state,
      track: this.current
        ? {
            id: this.current.id,
            title: this.current.title || this.current.input,
            artist: this.current.artist,
            durationMs: this.current.duration_ms,
            thumbnail: this.current.thumbnail,
            requestedBy: this.current.requested_by,
            isLive: this.current.source === 'stream',
          }
        : null,
      positionMs,
      progress: duration && duration > 0 ? Math.min(1, positionMs / duration) : 0,
      durationMs: duration,
      volume: this.volume,
      repeat: this.repeat,
      shuffle: this.shuffle,
      queueLength: this.repo.pending().length,
      maxQueue: this.maxQueue,
      stream: this.stream.status(),
      pipeline: this.pipelineDescription,
      lastError: this.lastError,
      startedAt: this.startedAt,
    };
  }

  private positionMs(): number {
    if (this.state === 'paused') return this.pausedOffsetMs;
    if (this.state !== 'playing' && this.state !== 'loading') return this.pausedOffsetMs;
    if (this.progressUs > 0) return this.baseOffsetMs + Math.round(this.progressUs / 1000);
    return this.baseOffsetMs + Math.max(0, Date.now() - this.wallStartedAt);
  }

  async enqueue(input: string, requestedBy: string | null = null): Promise<QueueRow> {
    const track = await resolveTrack(input);
    const item = this.repo.enqueue({
      input: track.input,
      title: track.title,
      artist: track.artist,
      durationMs: track.durationMs,
      thumbnail: track.thumbnail,
      requestedBy,
      source: track.source,
    });
    logger.info('music', 'Queued track', { id: item.id, title: track.title, requestedBy });
    this.trimQueue();
    this.emit('status');
    return item;
  }

  async enqueueResolved(track: ResolvedTrack, requestedBy: string | null = null): Promise<QueueRow> {
    const item = this.repo.enqueue({
      input: track.input,
      title: track.title,
      artist: track.artist,
      durationMs: track.durationMs,
      thumbnail: track.thumbnail,
      requestedBy,
      source: track.source,
    });
    this.trimQueue();
    this.emit('status');
    return item;
  }

  /** Keep at most maxQueue pending songs. The oldest songs go first. */
  private trimQueue(): void {
    try {
      const removed = this.repo.trimPending(this.maxQueue);
      if (removed > 0) logger.info('music', 'Queue full, oldest songs removed', { removed, limit: this.maxQueue });
    } catch (error) {
      logger.warn('music', 'Could not trim the queue', { message: error instanceof Error ? error.message : String(error) });
    }
  }

  /** Start playing if idle; otherwise make sure playback continues. */
  async play(): Promise<QueueRow | null> {
    if (this.state === 'paused' && this.current) {
      await this.resume();
      return this.current;
    }
    if (this.state === 'playing') return this.current;
    return this.playNext();
  }

  private toTrack(item: QueueRow): ResolvedTrack {
    return {
      input: item.input,
      streamUrl: null,
      title: item.title || item.input,
      artist: item.artist,
      durationMs: item.duration_ms,
      thumbnail: item.thumbnail,
      isLive: item.source === 'stream',
      source: (item.source as ResolvedTrack['source']) || 'url',
    };
  }

  private async playNext(): Promise<QueueRow | null> {
    if (this.advancing) return this.current;
    this.advancing = true;
    try {
      // Skip and stop advance normally; only a finished track loops under repeat "one".
      const pending = this.repo.pending();
      let next = pending[0] ?? null;
      if (!next && this.repeat === 'all' && this.history.length > 0) {
        for (const old of this.history.slice(-50)) {
          this.repo.enqueue({ input: old.input, title: old.title, artist: old.artist, durationMs: old.duration_ms, thumbnail: old.thumbnail, source: old.source });
        }
        this.trimQueue();
        next = this.repo.pending()[0] ?? null;
      }
      if (!next) {
        this.stopProcesses();
        this.current = null;
        this.state = 'idle';
        this.pausedOffsetMs = 0;
        this.persist();
        this.emit('track', null);
        this.emit('status');
        return null;
      }
      this.current = next;
      this.repo.setStatus(next.id, 'playing');
      await this.startItem(next, 0);
      return next;
    } finally {
      this.advancing = false;
    }
  }

  private async startItem(item: QueueRow, offsetMs: number): Promise<void> {
    this.stopProcesses();
    const runId = ++this.runId;
    this.stopRequested = false;
    this.progressUs = 0;
    this.baseOffsetMs = offsetMs;
    this.pausedOffsetMs = offsetMs;
    this.wallStartedAt = Date.now();
    this.state = 'loading';
    this.lastError = null;
    this.emit('track', item);
    this.emit('status');

    const track = this.toTrack(item);
    if (!settings.musicEnabled()) {
      this.state = 'idle';
      this.lastError = 'Music is disabled in settings.';
      return;
    }
    if (!this.stream.listening) {
      try {
        await this.stream.start();
      } catch (error) {
        this.lastError = error instanceof Error ? error.message : String(error);
        this.state = 'error';
        this.emit('error', this.lastError);
        return;
      }
    }

    const volumeFilter = `volume=${(this.volume / 100).toFixed(2)}`;
    const startSeconds = offsetMs / 1000;
    const isYoutube = track.source === 'youtube' || track.source === 'search';
    let source: ChildProcess | null = null;

    try {
      if (isYoutube) {
        const ytdlp = await ensureYtDlp();
        source = spawn(
          ytdlp,
          [
            ...ytdlpExtraArgs(),
            '-f',
            'bestaudio/best',
            '--no-playlist',
            '--no-warnings',
            '--quiet',
            '--no-progress',
            '-o',
            '-',
            track.input,
          ],
          { stdio: ['ignore', 'pipe', 'pipe'] },
        );
        this.children.push(source);
        source.stderr?.on('data', (chunk: Buffer) => {
          const text = chunk.toString().trim();
          if (text) logger.debug('music', 'yt-dlp', { text: text.slice(0, 300) });
        });
      }

      const args = [
        '-hide_banner',
        '-loglevel',
        'error',
        ...(track.isLive ? [] : ['-re']),
        ...(startSeconds > 1 ? ['-ss', startSeconds.toFixed(3)] : []),
        ...(isYoutube ? ['-i', 'pipe:0'] : ['-i', track.input]),
        '-vn',
        '-filter:a',
        volumeFilter,
        ...FFMPEG_MP3_ARGS,
        '-progress',
        'pipe:2',
        'pipe:1',
      ];
      const ffmpeg = spawn(config.tools.ffmpeg, args, { stdio: [isYoutube ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
      this.children.push(ffmpeg);
      this.transcoder = ffmpeg;
      this.pipelineDescription = isYoutube ? 'yt-dlp | ffmpeg → MP3' : 'ffmpeg → MP3';

      if (isYoutube && source?.stdout && ffmpeg.stdin) {
        source.stdout.pipe(ffmpeg.stdin);
        source.on('error', (error) => {
          if (runId !== this.runId) return;
          logger.error('music', 'Source process error', { message: error.message });
          this.failItem(error.message);
        });
      }

      ffmpeg.stdout?.on('data', (chunk: Buffer) => {
        this.stream.write(chunk);
      });

      ffmpeg.stderr?.on('data', (chunk: Buffer) => {
        const text = chunk.toString();
        for (const line of text.split('\n')) {
          const match = /^out_time_us=(\d+)/.exec(line.trim());
          if (match) this.progressUs = Number(match[1]);
        }
        if (/error|failed|invalid/i.test(text)) logger.warn('music', 'ffmpeg', { text: text.slice(0, 400) });
      });

      ffmpeg.on('error', (error: NodeJS.ErrnoException) => {
        if (runId !== this.runId) return;
        const message =
          error.code === 'ENOENT'
            ? 'FFmpeg was not found. Install FFmpeg or set FFMPEG_PATH.'
            : `FFmpeg failed: ${error.message}`;
        this.failItem(message);
      });

      ffmpeg.on('close', (code) => {
        if (this.stopRequested || runId !== this.runId) return;
        if (code === 0) {
          logger.info('music', 'Track finished', { title: track.title });
          this.onTrackEnded();
        } else {
          this.failItem(`Playback stopped with exit code ${code}.`);
        }
      });

      this.state = 'playing';
      this.startedAt = new Date().toISOString();
      this.persist();
      this.emit('status');
      logger.info('music', 'Playback started', { title: track.title, offsetMs, pipeline: this.pipelineDescription });
    } catch (error) {
      this.failItem(error instanceof Error ? error.message : String(error));
    }
  }

  private onTrackEnded(): void {
    if (this.current) {
      this.repo.setStatus(this.current.id, 'played');
      this.history.push(this.current);
      if (this.history.length > 100) this.history.shift();
    }
    this.stopProcesses();
    this.emit('end');
    if (this.repeat === 'one' && this.current) {
      void this.startItem(this.current, 0);
      return;
    }
    void this.playNext();
  }

  private failItem(message: string): void {
    if (this.stopRequested) return;
    this.lastError = message;
    this.state = 'error';
    logger.error('music', 'Playback error', { message });
    if (this.current) this.repo.setStatus(this.current.id, 'skipped');
    this.stopProcesses();
    this.persist();
    this.emit('error', message);
    this.emit('status');
    setTimeout(() => {
      void this.playNext();
    }, 2_000);
  }

  async pause(): Promise<void> {
    if (this.state !== 'playing' && this.state !== 'loading') return;
    this.pausedOffsetMs = this.positionMs();
    this.stopProcesses();
    this.state = 'paused';
    this.persist();
    this.emit('status');
    logger.info('music', 'Paused', { offsetMs: this.pausedOffsetMs });
  }

  async resume(): Promise<void> {
    if (this.state !== 'paused') {
      if (this.state === 'idle') await this.playNext();
      return;
    }
    if (!this.current) {
      await this.playNext();
      return;
    }
    await this.startItem(this.current, this.pausedOffsetMs);
  }

  async skip(): Promise<void> {
    if (this.current) {
      this.repo.setStatus(this.current.id, 'skipped');
      this.history.push(this.current);
    }
    this.stopProcesses();
    this.stopRequested = true;
    await this.playNext();
  }

  async previous(): Promise<void> {
    const last = this.history.pop();
    if (!last) throw new Error('There is no previous track in this session.');
    const pending = this.repo.pending();
    const item = this.repo.enqueue({
      input: last.input,
      title: last.title,
      artist: last.artist,
      durationMs: last.duration_ms,
      thumbnail: last.thumbnail,
      source: last.source,
    });
    this.repo.reorder([item.id, ...pending.map((p) => p.id)]);
    this.trimQueue();
    this.stopProcesses();
    this.stopRequested = true;
    this.current = null;
    await this.playNext();
  }

  async stop(clearQueue = true): Promise<void> {
    this.stopRequested = true;
    this.stopProcesses();
    if (this.current) this.repo.setStatus(this.current.id, 'played');
    this.current = null;
    if (clearQueue) this.repo.clearPending();
    this.state = 'idle';
    this.pausedOffsetMs = 0;
    this.progressUs = 0;
    this.persist();
    this.emit('track', null);
    this.emit('status');
  }

  async setVolume(volume: number): Promise<number> {
    const next = Math.min(200, Math.max(0, Math.round(volume)));
    const offset = this.positionMs();
    this.volume = next;
    settings.update({ 'music.volume': next });
    if ((this.state === 'playing' || this.state === 'loading') && this.current) {
      // FFmpeg applies volume as a filter, so the stream restarts at the same position.
      this.stopProcesses();
      await this.startItem(this.current, offset);
    } else {
      this.persist();
      this.emit('status');
    }
    return this.volume;
  }

  pendingQueue(): QueueRow[] {
    return this.repo.pending();
  }

  setRepeat(mode: RepeatMode): RepeatMode {
    this.repeat = mode;
    this.persist();
    this.emit('status');
    return this.repeat;
  }

  cycleRepeat(): RepeatMode {
    const order: RepeatMode[] = ['off', 'one', 'all'];
    const index = order.indexOf(this.repeat);
    return this.setRepeat(order[(index + 1) % order.length] as RepeatMode);
  }

  toggleShuffle(): boolean {
    this.shuffle = !this.shuffle;
    if (this.shuffle) this.repo.shufflePending();
    this.persist();
    this.emit('status');
    return this.shuffle;
  }

  async removeFromQueue(id: number): Promise<void> {
    this.repo.remove(id);
    this.emit('status');
  }

  private stopProcesses(): void {
    this.runId += 1;
    for (const child of this.children) {
      try {
        if (!child.killed) child.kill('SIGKILL');
      } catch {
        /* already gone */
      }
    }
    this.children = [];
    this.transcoder = null;
    this.progressUs = 0;
    this.pipelineDescription = null;
  }

  private persist(): void {
    try {
      this.repo.saveState({
        current_item_id: this.current?.id ?? null,
        offset_ms: this.positionMs(),
        volume: this.volume,
        repeat_mode: this.repeat,
        shuffle: this.shuffle ? 1 : 0,
        was_playing: this.state === 'playing' || this.state === 'loading' || this.state === 'paused' ? 1 : 0,
      });
    } catch (error) {
      logger.warn('music', 'Could not persist playback state', { message: error instanceof Error ? error.message : String(error) });
    }
  }

  async shutdown(): Promise<void> {
    if (this.progressTimer) clearInterval(this.progressTimer);
    if (this.persistTimer) clearInterval(this.persistTimer);
    this.persist();
    this.stopProcesses();
    await this.stream.stop();
  }
}
