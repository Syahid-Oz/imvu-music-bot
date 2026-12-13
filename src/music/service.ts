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
    return {
      ...np,
      mode: settings.musicMode(),
      enabled: settings.musicEnabled(),
      radioPush: this.radioPush,
      imvuRadio: this.imvu.radioInfo,
      audibleInImvu: this.audibleInImvu(),
      audibleNote: this.audibleInImvu()
        ? 'Visitors hear this through the IMVU room radio, which plays the bot\'s MP3 stream URL.'
        : 'Audio is not reaching IMVU visitors. The bot is either in local mode, the room has no radio, or the public HTTPS stream URL is not configured.',
    };
  }

  /** True only when the room radio is actually playing our stream. */
  audibleInImvu(): boolean {
    if (settings.musicMode() !== 'radio') return false;
    const radio = this.imvu.radioInfo;
    if (!radio.supported || !radio.playing || !radio.stationUrl) return false;
    return radio.stationUrl === this.player.stream.publicUrl();
  }
}
