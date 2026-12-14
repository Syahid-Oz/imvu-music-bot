import { EventEmitter } from 'node:events';
import { config } from './config.js';
import { logger } from './logger.js';
import { settings } from './settings.js';
import { ImvuConnection, type IncomingMessage } from './imvu/connection.js';
import { registerCommands } from './imvu/commands.js';
import { AiAssistant } from './ai/assistant.js';
import { WelcomeService } from './welcome/service.js';
import { MusicService } from './music/service.js';
import { VisitorsRepo, WelcomeRepo, MusicRepo, PositionsRepo, OutfitPresetsRepo, LogsRepo, ImRepo, MemoryRepo } from './db/repositories.js';

export class AssistantApp extends EventEmitter {
  readonly imvu = new ImvuConnection();
  readonly ai = new AiAssistant();
  readonly welcome = new WelcomeService(this.imvu, this.ai);
  readonly music = new MusicService(this.imvu);
  readonly visitors = new VisitorsRepo();
  readonly welcomeRepo = new WelcomeRepo();
  readonly musicRepo = new MusicRepo();
  readonly positions = new PositionsRepo();
  readonly outfitPresets = new OutfitPresetsRepo();
  readonly logs = new LogsRepo();
  readonly im = new ImRepo();
  readonly memory = new MemoryRepo();
  readonly startedAt = Date.now();
  private wired = false;

  async start(): Promise<void> {
    this.wire();
    await this.music.init();
    await this.imvu.start();
    logger.info('app', 'Assistant started', { port: config.port, dataDir: config.dataDir });
  }

  private wire(): void {
    if (this.wired) return;
    this.wired = true;

    this.imvu.on('ready', (bot) => {
      registerCommands(bot, { imvu: this.imvu, music: this.music });
      this.emit('update');
    });

    this.imvu.on('state', () => this.emit('update'));
    this.imvu.on('participants', () => this.emit('update'));
    this.imvu.on('radio', () => this.emit('update'));

    this.imvu.on('join', (participant) => {
      logger.info('room', 'Visitor joined', { user: participant.displayName, userId: participant.userId });
      void this.welcome.handleJoin(participant);
      this.emit('update');
    });

    this.imvu.on('leave', (participant) => {
      logger.info('room', 'Visitor left', { user: participant.displayName, userId: participant.userId });
      this.emit('update');
    });

    this.imvu.on('message', (message) => {
      void this.handleRoomMessage(message);
    });

    this.imvu.on('error', (error) => {
      logger.error('app', 'IMVU error', { message: error.message });
      this.emit('update');
    });

    this.music.player.on('status', () => this.emit('update'));
    this.music.player.on('track', () => this.emit('update'));
    this.music.player.on('error', (message) => {
      logger.error('music', 'Player error', { message });
      this.emit('update');
    });
    this.music.player.on('end', () => this.emit('update'));
  }

  private async handleRoomMessage(message: IncomingMessage): Promise<void> {
    if (message.isCommand) return;
    if (!settings.aiEnabled()) return;
    const contextId = message.conversationId ? `im:${message.conversationId}` : this.imvu.roomId || 'default';
    try {
      const reply = await this.ai.handle(contextId, message);
      if (!reply) return;
      await message.reply(reply);
      logger.info(message.conversationId ? 'inbox' : 'ai', 'AI reply sent', {
        user: message.username,
        direct: Boolean(message.conversationId),
        reply: reply.slice(0, 160),
      });
      this.emit('update');
    } catch (error) {
      logger.error('ai', 'Could not deliver AI reply', { message: error instanceof Error ? error.message : String(error) });
    }
  }

  snapshot(): Record<string, unknown> {
    return {
      generatedAt: new Date().toISOString(),
      version: config.version,
      system: {
        uptimeSeconds: Math.round(process.uptime()),
        startedAt: new Date(this.startedAt).toISOString(),
        node: process.version,
        env: config.env,
        memoryMb: Math.round(process.memoryUsage().rss / 1024 / 1024),
        dataDir: config.dataDir,
        dashboardPort: config.port,
      },
      settings: settings.snapshot(),
      imvu: this.imvu.status(),
      ai: this.ai.snapshot(),
      welcome: this.welcome.snapshot(),
      music: this.music.status(),
      counts: {
        visitors: this.visitors.count(),
        welcomeTemplates: this.welcomeRepo.list().length,
        queue: this.musicRepo.pending().length,
        positions: this.positions.list().length,
        conversations: this.im.threads().length,
        memories: this.memory.count(),
      },
    };
  }

  async stop(): Promise<void> {
    logger.info('app', 'Shutting down');
    await this.imvu.stop();
    await this.music.player.shutdown();
  }
}
