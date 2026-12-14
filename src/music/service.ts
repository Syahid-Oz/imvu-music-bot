import { logger } from '../logger.js';
import { settings } from '../settings.js';
import type { ImvuConnection } from '../imvu/connection.js';
import { MusicPlayer, type NowPlaying } from './player.js';

export interface RadioPushState {
  lastPushedUrl: string | null;
  lastPushedAt: string | null;
  lastError: string | null;
  syncing: boolean;
}

/**
 * Ties the playback engine to the room: the bot hosts an MP3 stream, and the IMVU
 * room radio is pointed at that stream so visitors actually hear it.
 */
export class MusicService {
  readonly player = new MusicPlayer();
  radioPush: RadioPushState = { lastPushedUrl: null, lastPushedAt: null, lastError: null, syncing: false };

  constructor(private readonly imvu: ImvuConnection) {}

  async init(): Promise<void> {
    this.player.on('track', (item) => {
      if (!item) return;
      void this.syncRadio();
    });
    this.player.on('end', () => {
      void this.syncRadio();
    });
    await this.player.init();
  }

  /** Point the IMVU room radio at our stream if it is not already there. */
  async syncRadio(): Promise<void> {
    if (!settings.musicEnabled() || settings.musicMode() !== 'radio' || !settings.musicAutoPush()) return;
    if (this.radioPush.syncing) return;
    if (!this.imvu.isOnline() || !this.imvu.radioInfo.supported) return;
    this.radioPush.syncing = true;
    try {
      const url = this.player.stream.publicUrl();
      if (!url.startsWith('https://')) {
        this.radioPush.lastError =
          'IMVU radio needs a public HTTPS stream URL. Set MUSIC_PUBLIC_STREAM_URL to the HTTPS address of this server.';
        return;
      }
      const current = await this.imvu.refreshRadio();
      if (current.playing && current.stationUrl === url) {
        this.radioPush.lastPushedUrl = url;
        this.radioPush.lastError = null;
        return;
      }
      await this.imvu.pushRadioStation(url, `${settings.botName()} Radio`);
      this.radioPush = {
        lastPushedUrl: url,
        lastPushedAt: new Date().toISOString(),
        lastError: null,
        syncing: false,
      };
      logger.info('music', 'IMVU room radio set to bot stream', { url });
    } catch (error) {
      this.radioPush.lastError = error instanceof Error ? error.message : String(error);
      logger.error('music', 'Could not update the IMVU room radio', { message: this.radioPush.lastError });
    } finally {
      this.radioPush.syncing = false;
    }
  }

  async pushNow(): Promise<RadioPushState> {
    await this.syncRadio();
    return this.radioPush;
  }

  async setMode(mode: 'radio' | 'local'): Promise<void> {
    settings.update({ 'music.mode': mode });
    if (mode === 'radio') await this.syncRadio();
  }

  nowPlaying(): NowPlaying {
    return this.player.nowPlaying();
  }

  status(): Record<string, unknown> {
    const np = this.player.nowPlaying();
    const stream = this.player.stream.status();
    const radio = this.imvu.radioInfo;
    const streamHealthy =
      Boolean(stream.listening) &&
      Boolean(stream.publicUrlConfigured) &&
      String(stream.publicUrl || '').startsWith('https://') &&
      (typeof stream.lastAudioChunkAt === 'string' || Number(stream.bytesWritten || 0) > 0);
    const botStreamSelected = Boolean(radio.stationUrl) && radio.stationUrl === this.player.stream.publicUrl();
    return {
      ...np,
      mode: settings.musicMode(),
      enabled: settings.musicEnabled(),
      radioPush: this.radioPush,
      imvuRadio: radio,
      imvuRadioPermission: this.imvu.radioPermission,
      audibleNote:
        'The indicators below show configuration and connections. They cannot prove that a visitor has unmuted IMVU audio.',
      radioConfigured: Boolean(radio.supported),
      radioPlaying: Boolean(radio.playing),
      botStreamSelected,
      streamHealth: {
        listening: Boolean(stream.listening),
        publicUrlConfigured: Boolean(stream.publicUrlConfigured),
        publicUrlIsHttps: String(stream.publicUrl || '').startsWith('https://'),
        lastAudioChunkAt: stream.lastAudioChunkAt ?? null,
        bytesWritten: stream.bytesWritten,
        activeListeners: stream.listeners,
        healthy: streamHealthy,
      },
      listenerStatus: {
        count: stream.listeners,
        connected: Number(stream.listeners || 0) > 0,
      },
    };
  }

}
