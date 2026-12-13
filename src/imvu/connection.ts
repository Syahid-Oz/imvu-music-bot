import { EventEmitter } from 'node:events';
import { Client, type ChatParticipant, type RoomRadio, type Room } from '@imvu/client';
import { Bot, type BotMessage, type Role } from '@imvu/bot';
import { REST } from '@imvu/rest';
import { config } from '../config.js';
import { logger } from '../logger.js';
import { settings } from '../settings.js';
import { getDb, nowIso } from '../db/index.js';

export type ConnectionState =
  | 'disabled'
  | 'unconfigured'
  | 'offline'
  | 'connecting'
  | 'authenticating'
  | 'joining'
  | 'online'
  | 'reconnecting'
  | 'error';

export interface RoomParticipant {
  userId: string;
  username: string;
  displayName: string;
  avatarUrl: string;
  seatNumber: number | null;
  seatFurniId: number | null;
  joinedAt: string | null;
}

export interface ImvuAccountInfo {
  userId: string;
  username: string;
  displayName: string;
  avatarUrl: string;
  avatarPortrait: string;
}

export interface RadioInfo {
  supported: boolean;
  playing: boolean;
  stationUrl: string;
  stationName: string;
  lastError: string | null;
}

export type CapabilityStatus =
  | 'supported_api'
  | 'supported_room_client'
  | 'supported_external'
  | 'readonly'
  | 'experimental'
  | 'unsupported';

export interface CapabilityEntry {
  status: CapabilityStatus;
  label: string;
  detail: string;
}

export interface CapabilityReport {
  chatPresence: CapabilityEntry;
  avatar: CapabilityEntry;
  position: CapabilityEntry;
  outfit: CapabilityEntry;
  displayName: CapabilityEntry;
  radio: CapabilityEntry;
  ai: CapabilityEntry;
  musicBackend: CapabilityEntry;
}

export const CAPABILITY_LABELS: Record<CapabilityStatus, string> = {
  supported_api: 'Supported through IMVU API',
  supported_room_client: 'Supported through IMVU room client only',
  supported_external: 'Supported through an external service',
  readonly: 'Read-only through the current library',
  experimental: 'Experimental and unverified',
  unsupported: 'Not currently supported',
};

export interface IncomingMessage {
  userId: string;
  username: string;
  displayName: string;
  text: string;
  whisper: boolean;
  isCommand: boolean;
  receivedAt: Date;
  reply: (text: string) => Promise<void>;
}

interface ConnectionEvents {
  state: [ConnectionState, string | null];
  ready: [Bot];
  message: [IncomingMessage];
  join: [RoomParticipant];
  leave: [RoomParticipant];
  participants: [RoomParticipant[]];
  radio: [RadioInfo];
  error: [Error];
}

const RECONNECT_DELAYS = [2_000, 5_000, 15_000, 30_000, 60_000];

export class ImvuConnection extends EventEmitter<ConnectionEvents> {
  state: ConnectionState = 'offline';
  lastError: string | null = null;
  account: ImvuAccountInfo | null = null;
  roomId = '';
  roomName = '';
  roomInfo: { name: string; owner: string; occupancy: number; capacity: number; type: string } | null = null;
  radioInfo: RadioInfo = { supported: false, playing: false, stationUrl: '', stationName: '', lastError: null };
  connectedAt: string | null = null;
  reconnectAttempts = 0;
  lastEventAt: string | null = null;

  private client: Client | null = null;
  private bot: Bot | null = null;
  private radio: RoomRadio | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private watchdog: NodeJS.Timeout | null = null;
  private starting = false;
  private stopping = false;

  isOnline(): boolean {
    return this.state === 'online' && Boolean(this.bot?.rooms.get(this.roomId));
  }

  presence(): {
    authenticated: boolean;
    clientConnected: boolean;
    roomJoined: boolean;
    inRoom: boolean;
    account: ImvuAccountInfo | null;
    botUserId: string | null;
    participantCount: number;
    connectedAt: string | null;
    lastEventAt: string | null;
    state: ConnectionState;
    lastError: string | null;
  } {
    const room = this.bot?.rooms.get(this.roomId);
    const inRoom = Boolean(this.account?.userId) && this.participants().some((p) => p.userId === this.account?.userId);
    return {
      authenticated: Boolean(this.account),
      clientConnected: Boolean(this.client && this.bot),
      roomJoined: Boolean(room),
      inRoom,
      account: this.account,
      botUserId: this.account?.userId ?? null,
      participantCount: this.participants().length,
      connectedAt: this.connectedAt,
      lastEventAt: this.lastEventAt,
      state: this.state,
      lastError: this.lastError,
    };
  }

  async refreshAccount(): Promise<ImvuAccountInfo | null> {
    if (!this.client) return this.account;
    try {
      const user = this.client.account.user;
      const previous = this.account;
      this.account = {
        userId: user.id,
        username: user.username,
        displayName: user.displayName || user.username,
        avatarUrl: user.avatarImage,
        avatarPortrait: user.avatarPortraitImage,
      };
      if (previous && (previous.displayName !== this.account.displayName || previous.username !== this.account.username)) {
        logger.info('imvu', 'Account information changed', {
          from: `${previous.displayName} (@${previous.username})`,
          to: `${this.account.displayName} (@${this.account.username})`,
        });
      }
      this.persistAccountReference();
      return this.account;
    } catch (error) {
      logger.warn('imvu', 'Could not refresh account information', {
        message: error instanceof Error ? error.message : String(error),
      });
      return this.account;
    }
  }

  async checkPresence(): Promise<{ present: boolean; reason: string; participant: RoomParticipant | null }> {
    if (!this.isOnline()) {
      return { present: false, reason: 'The bot is not online in a room.', participant: null };
    }
    const participant = this.participants().find((p) => p.userId === this.account?.userId) ?? null;
    if (participant) {
      return { present: true, reason: 'The bot account is present in the room participant list.', participant };
    }
    // The chat session can be alive even before the participant record is visible.
    if (this.bot?.rooms.get(this.roomId)) {
      return { present: true, reason: 'The room session is open; the participant record has not appeared yet.', participant: null };
    }
    return { present: false, reason: 'The bot is not listed among room participants.', participant: null };
  }

  participants(): RoomParticipant[] {
    const room = this.bot?.rooms.get(this.roomId);
    if (!room) return [];
    return [...room.participants.values()].map((p) => this.toParticipant(p));
  }

  private toParticipant(p: ChatParticipant): RoomParticipant {
    const user = p.user;
    return {
      userId: p.userId,
      username: user?.username ?? '',
      displayName: user?.displayName || user?.username || `User ${p.userId}`,
      avatarUrl: user?.avatarImage ?? '',
      seatNumber: Number.isFinite(p.seatNumber) ? p.seatNumber : null,
      seatFurniId: Number.isFinite(p.seatFurniId) ? p.seatFurniId : null,
      joinedAt: p.created || null,
    };
  }

  private setState(state: ConnectionState, error: string | null = null): void {
    this.state = state;
    if (error !== null) this.lastError = error;
    else if (state === 'online') this.lastError = null;
    this.emit('state', state, this.lastError);
    logger.info('imvu', `state → ${state}`, error ? { error } : undefined);
  }

  capabilities(): CapabilityReport {
    return {
      chatPresence: {
        status: 'supported_api',
        label: CAPABILITY_LABELS.supported_api,
        detail:
          'The bot logs in as its IMVU account and joins the room chat. Other visitors see the account join the room, and its chat lines appear as that account.',
      },
      avatar: {
        status: 'supported_room_client',
        label: CAPABILITY_LABELS.supported_room_client,
        detail:
          'Room presence is real, but the IMVU API does not let a third-party client render or control the 3D avatar body. The avatar you see is the account\'s own saved look, positioned by the IMVU room client, not by this bot.',
      },
      position: {
        status: 'unsupported',
        label: CAPABILITY_LABELS.unsupported,
        detail:
          'IMVU exposes no X/Y/Z or rotation control for avatars to third-party clients. Positions can be saved here as named presets, but they cannot be applied. Only IMVU room scripts (VIP Live Room alpha) can move a presenter to a seat node, and that feature is not available through this API.',
      },
      outfit: {
        status: 'readonly',
        label: CAPABILITY_LABELS.readonly,
        detail:
          'The bot can read the account\'s current look and outfit product ids, but the API has no endpoint to change which products the account wears. Change the outfit in the IMVU client.',
      },
      displayName: {
        status: 'readonly',
        label: CAPABILITY_LABELS.readonly,
        detail:
          'The bot reads the account username and display name from the IMVU account. Changing the display name requires the IMVU client or account settings.',
      },
      radio: {
        status: this.radioInfo.supported ? 'supported_api' : 'unsupported',
        label: this.radioInfo.supported ? CAPABILITY_LABELS.supported_api : CAPABILITY_LABELS.unsupported,
        detail: this.radioInfo.supported
          ? 'The room radio (web_radio) is available. This bot can set the station URL and turn it On Air when the account owns or moderates the room.'
          : 'No room radio was found, or the account lacks owner/moderator rights. Music will only play inside this server until a radio is available.',
      },
      ai: {
        status: 'supported_external',
        label: CAPABILITY_LABELS.supported_external,
        detail:
          'AI replies are generated by an external provider (OpenAI-compatible or local Ollama) and posted as normal room chat. No IMVU AI API is used.',
      },
      musicBackend: {
        status: 'supported_external',
        label: CAPABILITY_LABELS.supported_external,
        detail:
          'Playback runs on this server (FFmpeg/yt-dlp) and is exposed through a public MP3 stream. IMVU visitors hear it only through the room radio.',
      },
    };
  }

  async start(): Promise<void> {
    if (this.starting) return;
    this.starting = true;
    this.stopping = false;
    try {
      if (!settings.imvuEnabled()) {
        this.setState('disabled', 'IMVU is disabled in settings.');
        return;
      }
      if (!config.imvu.username || !config.imvu.password) {
        this.setState('unconfigured', 'Set IMVU_USERNAME and IMVU_PASSWORD in the environment.');
        return;
      }
      await this.connect();
    } finally {
      this.starting = false;
    }
  }

  private async connect(): Promise<void> {
    this.clearReconnect();
    this.roomId = settings.roomId();
    this.roomName = settings.roomName();
    this.setState(this.reconnectAttempts > 0 ? 'reconnecting' : 'connecting');

    try {
      const rest = new REST({ cookiePath: config.imvu.cookiePath });
      const client = new Client(rest);
      this.client = client;
      this.setState('authenticating');
      await client.login(config.imvu.username, config.imvu.password);

      const user = client.account.user;
      this.account = {
        userId: user.id,
        username: user.username,
        displayName: user.displayName || user.username,
        avatarUrl: user.avatarImage,
        avatarPortrait: user.avatarPortraitImage,
      };
      logger.info('imvu', 'Logged in', { username: this.account.username, userId: this.account.userId });
      this.persistAccountReference();

      const admins = [settings.ownerId(), this.account.userId].filter((id): id is string => Boolean(id));
      const bot = new Bot({
        client,
        prefix: settings.prefix(),
        admins,
        help: false,
        ims: false,
        rejoin: { afterBoot: false, delays: RECONNECT_DELAYS },
        rateLimit: { messages: 4, perMs: 5_000 },
        globalRateLimit: { messages: 20, perMs: 10_000 },
      });
      this.bot = bot;
      this.attach(bot);

      if (this.roomId && settings.imvuAutoJoin()) {
        this.setState('joining');
        const room = await bot.join(this.roomId);
        this.roomInfo = {
          name: room.name,
          owner: room.room.ownerUsername,
          occupancy: room.room.occupancy,
          capacity: room.room.capacity,
          type: room.room.type,
        };
        logger.info('imvu', 'Joined room', { roomId: this.roomId, name: room.name });
        this.persistAccountReference();
        await this.loadRadio(room.room);
      } else {
        logger.warn('imvu', 'No room id configured; connected without joining a room.');
      }

      this.connectedAt = new Date().toISOString();
      this.reconnectAttempts = 0;
      this.setState('online');
      this.emit('ready', bot);
      this.startWatchdog();
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      logger.error('imvu', 'Connection failed', { message: err.message });
      this.setState('error', err.message);
      this.emit('error', err);
      this.scheduleReconnect();
    }
  }

  private attach(bot: Bot): void {
    bot.on('participantJoin', (participant) => {
      this.lastEventAt = new Date().toISOString();
      const p = this.toParticipant(participant);
      this.emit('join', p);
      this.emit('participants', this.participants());
    });

    bot.on('participantLeave', (event) => {
      this.lastEventAt = new Date().toISOString();
      this.emit('leave', this.toParticipant(event.participant));
      this.emit('participants', this.participants());
    });

    bot.on('roomJoin', (room) => {
      this.lastEventAt = new Date().toISOString();
      logger.info('imvu', 'Room joined event', { roomId: room.id });
      this.emit('participants', this.participants());
    });

    bot.on('roomRejoin', (room) => {
      logger.info('imvu', 'Room rejoined', { roomId: room.id });
      this.setState('online');
      this.emit('participants', this.participants());
    });

    bot.on('roomLeave', (room, reason) => {
      logger.warn('imvu', 'Room left', { roomId: room.id, reason });
      if (this.stopping) return;
      this.setState('reconnecting', `Room session ended (${reason}). Reconnecting…`);
      this.scheduleReconnect();
      this.emit('participants', []);
    });

    bot.on('booted', (room, by) => {
      logger.warn('imvu', 'Booted from room', { roomId: room.id, by });
      this.lastError = `Bot was booted from the room by ${by}. It will not rejoin automatically.`;
      this.setState('error', this.lastError);
    });

    bot.on('message', (message: BotMessage) => {
      this.lastEventAt = new Date().toISOString();
      const author = message.author;
      if (this.account && author.id === this.account.userId) return;
      // A command is any line that starts with the configured prefix.
      const isCommand = !message.whisper && message.text.trimStart().startsWith(settings.prefix());
      this.emit('message', {
        userId: author.id,
        username: author.username,
        displayName: author.displayName || author.username,
        text: message.text,
        whisper: message.whisper,
        isCommand,
        receivedAt: message.receivedAt,
        reply: (text: string) => message.reply(text),
      });
    });

    bot.on('commandError', (error) => {
      logger.error('commands', 'Command failed', { message: error.message });
    });

    bot.on('denied', (context) => {
      logger.warn('commands', 'Command denied', {
        command: context.command,
        user: context.author.username,
        role: context.role,
      });
    });

    bot.on('error', (error) => {
      logger.error('imvu', 'Bot error', { message: error.message });
      this.lastError = error.message;
    });
  }

  /** Store account/room references only. Credentials stay in the environment. */
  private persistAccountReference(): void {
    if (!this.account) return;
    try {
      const db = getDb();
      const now = nowIso();
      db.prepare(
        `INSERT INTO imvu_accounts (username, user_id, display_name, room_id, room_name, is_default, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 1, ?, ?)
         ON CONFLICT(username) DO UPDATE SET user_id = excluded.user_id, display_name = excluded.display_name,
           room_id = excluded.room_id, room_name = excluded.room_name, updated_at = excluded.updated_at`,
      ).run(
        this.account.username,
        this.account.userId,
        this.account.displayName,
        this.roomId || null,
        this.roomInfo?.name || this.roomName || null,
        now,
        now,
      );
    } catch (error) {
      logger.warn('imvu', 'Could not store account reference', {
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async loadRadio(room: Room): Promise<void> {
    try {
      const radio = await room.radio();
      this.radio = radio;
      if (!radio) {
        this.radioInfo = {
          supported: false,
          playing: false,
          stationUrl: '',
          stationName: '',
          lastError: 'This room has no media/radio experience.',
        };
      } else {
        this.radioInfo = {
          supported: true,
          playing: radio.playing,
          stationUrl: radio.stationUrl,
          stationName: radio.stationName,
          lastError: null,
        };
      }
    } catch (error) {
      this.radioInfo = {
        supported: false,
        playing: false,
        stationUrl: '',
        stationName: '',
        lastError: error instanceof Error ? error.message : String(error),
      };
    }
    this.emit('radio', this.radioInfo);
  }

  async refreshRadio(): Promise<RadioInfo> {
    const roomEntry = this.bot?.rooms.get(this.roomId);
    if (!roomEntry) return this.radioInfo;
    if (!this.radio) {
      await this.loadRadio(roomEntry.room);
      return this.radioInfo;
    }
    try {
      await this.radio.refresh();
      this.radioInfo = {
        supported: true,
        playing: this.radio.playing,
        stationUrl: this.radio.stationUrl,
        stationName: this.radio.stationName,
        lastError: null,
      };
    } catch (error) {
      this.radioInfo = { ...this.radioInfo, lastError: error instanceof Error ? error.message : String(error) };
    }
    this.emit('radio', this.radioInfo);
    return this.radioInfo;
  }

  /** Point the room radio at an externally reachable MP3 stream and turn it On Air. */
  async pushRadioStation(url: string, name = 'Room Assistant'): Promise<RadioInfo> {
    if (!this.isOnline()) throw new Error('The bot is not online in a room.');
    if (!this.radio) {
      const roomEntry = this.bot?.rooms.get(this.roomId);
      if (roomEntry) await this.loadRadio(roomEntry.room);
    }
    if (!this.radio) throw new Error('This room has no radio experience to control.');
    await this.radio.setStation(url, name);
    await this.radio.start();
    return this.refreshRadio();
  }

  async startRadio(): Promise<RadioInfo> {
    if (!this.radio) throw new Error('No room radio available.');
    await this.radio.start();
    return this.refreshRadio();
  }

  async stopRadio(): Promise<RadioInfo> {
    if (!this.radio) throw new Error('No room radio available.');
    await this.radio.stop();
    return this.refreshRadio();
  }

  async lookupProduct(productId: string): Promise<Record<string, unknown> | null> {
    if (!this.client) throw new Error('IMVU client is not connected.');
    try {
      const product = await this.client.products.fetch(productId);
      if (!product) return null;
      return {
        id: product.id,
        name: product.name,
        creatorId: product.creatorId,
        creatorName: product.creatorName,
        price: product.price,
        discountPrice: product.discountPrice,
        image: product.image,
        page: product.page,
        rating: product.rating,
        isPurchasable: product.isPurchasable,
        gender: product.gender,
        categories: product.categories,
        types: product.types,
        tags: product.tags,
      };
    } catch (error) {
      logger.warn('imvu', 'Product lookup failed', { productId, message: error instanceof Error ? error.message : String(error) });
      return null;
    }
  }

  async currentOutfit(): Promise<{ productIds: string[]; lookUrl: string; account: ImvuAccountInfo | null }> {
    await this.refreshAccount();
    let productIds: string[] = [];
    let lookUrl = '';
    if (this.client) {
      try {
        const avatar = await this.client.account.avatar();
        productIds = this.participantProductIdsFromLookUrl(avatar.lookUrl);
        lookUrl = avatar.lookUrl;
      } catch (error) {
        logger.warn('imvu', 'Could not read account avatar', { message: error instanceof Error ? error.message : String(error) });
      }
    }
    // Fall back to the room participant record for the bot account.
    if (productIds.length === 0 && this.account) {
      const participant = this.participants().find((p) => p.userId === this.account?.userId);
      if (participant) {
        // participant product ids not stored in RoomParticipant; fetch from ChatParticipant if possible
      }
    }
    return { productIds, lookUrl, account: this.account };
  }

  private participantProductIdsFromLookUrl(lookUrl: string): string[] {
    const first = lookUrl.split(/[?#]/)[0];
    const parts = (first ?? '').split('/').filter(Boolean);
    const segment = parts.length ? (parts[parts.length - 1] as string) : '';
    if (!segment || !lookUrl.includes('/look/')) return [];
    return decodeURIComponent(segment).split(',').filter((id) => /^\d+$/.test(id));
  }

  validateFurnishing(furniId: string | number): { valid: boolean; reason: string; usedBy: string[] } {
    const id = Number(furniId);
    if (!Number.isFinite(id) || id <= 0) {
      return { valid: false, reason: 'Furnishing id must be a positive number.', usedBy: [] };
    }
    const usedBy = this.participants()
      .filter((p) => p.seatFurniId === id)
      .map((p) => p.displayName || p.username || p.userId);
    if (usedBy.length > 0) {
      return { valid: true, reason: 'The furnishing is currently in use in this room.', usedBy };
    }
    return { valid: false, reason: 'No participant currently uses this furnishing id in the room.', usedBy: [] };
  }

  async say(text: string): Promise<void> {
    if (!this.isOnline() || !this.bot) throw new Error('The bot is not connected to a room.');
    const room = this.bot.rooms.get(this.roomId);
    if (!room) throw new Error('The bot is not in the room.');
    await room.say(text);
  }

  async sendWelcome(text: string): Promise<void> {
    await this.say(text);
  }

  async joinRoom(roomId: string): Promise<void> {
    if (!this.bot) throw new Error('IMVU client is not connected.');
    if (this.roomId) await this.leaveRoom();
    this.roomId = roomId;
    settings.update({ 'imvu.roomId': roomId });
    const room = await this.bot.join(roomId);
    this.roomName = room.name;
    this.roomInfo = {
      name: room.name,
      owner: room.room.ownerUsername,
      occupancy: room.room.occupancy,
      capacity: room.room.capacity,
      type: room.room.type,
    };
    await this.loadRadio(room.room);
    this.emit('participants', this.participants());
  }

  async leaveRoom(): Promise<void> {
    if (!this.bot || !this.roomId) return;
    await this.bot.leave(this.roomId);
    this.emit('participants', []);
  }

  /** Avatar position is not exposed by the IMVU API. Never reports success. */
  async applyPosition(): Promise<never> {
    throw new Error(
      'IMVU does not expose avatar positioning (X/Y/Z or rotation) to third-party clients. The preset was saved, but it cannot be applied.',
    );
  }

  private startWatchdog(): void {
    if (this.watchdog) clearInterval(this.watchdog);
    this.watchdog = setInterval(() => {
      if (this.stopping) return;
      if (settings.imvuAutoJoin() && this.roomId && this.state === 'online' && !this.bot?.rooms.get(this.roomId)) {
        logger.warn('imvu', 'Watchdog: bot is missing from the room, reconnecting');
        this.scheduleReconnect();
      }
    }, 30_000);
  }

  private scheduleReconnect(): void {
    if (this.stopping || this.reconnectTimer) return;
    if (!settings.imvuEnabled()) return;
    const delay = RECONNECT_DELAYS[Math.min(this.reconnectAttempts, RECONNECT_DELAYS.length - 1)] as number;
    this.reconnectAttempts += 1;
    this.setState(this.reconnectAttempts > 1 ? 'reconnecting' : 'error', this.lastError);
    logger.info('imvu', `Reconnect scheduled in ${Math.round(delay / 1000)}s`, { attempt: this.reconnectAttempts });
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connect();
    }, delay);
  }

  private clearReconnect(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  async stop(): Promise<void> {
    this.stopping = true;
    this.clearReconnect();
    if (this.watchdog) {
      clearInterval(this.watchdog);
      this.watchdog = null;
    }
    try {
      if (this.bot) await this.bot.stop();
    } catch (error) {
      logger.warn('imvu', 'Error while stopping bot', { message: error instanceof Error ? error.message : String(error) });
    }
    this.bot = null;
    this.client = null;
    this.radio = null;
    this.setState('offline', this.lastError);
  }

  status(): Record<string, unknown> {
    return {
      state: this.state,
      lastError: this.lastError,
      account: this.account,
      room: {
        id: this.roomId,
        name: this.roomInfo?.name || this.roomName || '',
        owner: this.roomInfo?.owner || '',
        occupancy: this.roomInfo?.occupancy ?? this.participants().length,
        capacity: this.roomInfo?.capacity ?? 0,
        type: this.roomInfo?.type || '',
        joined: this.isOnline(),
      },
      participants: this.participants(),
      participantsOnline: this.participants().length,
      presence: this.presence(),
      connectedAt: this.connectedAt,
      reconnectAttempts: this.reconnectAttempts,
      lastEventAt: this.lastEventAt,
      radio: this.radioInfo,
      capabilities: this.capabilities(),
      credentialsConfigured: Boolean(config.imvu.username && config.imvu.password),
      cookieSessionPath: config.imvu.cookiePath,
    };
  }
}
