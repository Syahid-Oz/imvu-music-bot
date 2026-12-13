import { logger } from '../logger.js';
import { settings } from '../settings.js';
import { VisitorsRepo, WelcomeRepo, type WelcomeRow } from '../db/repositories.js';
import type { ImvuConnection, RoomParticipant } from '../imvu/connection.js';
import type { AiAssistant } from '../ai/assistant.js';

const FALLBACK = 'Welcome to the room, {username}! Enjoy your stay.';

export class WelcomeService {
  private readonly visitors = new VisitorsRepo();
  private readonly welcomeRepo = new WelcomeRepo();
  private readonly recentlyGreeted = new Map<string, number>();
  private readonly pending = new Set<string>();
  stats = { greetingsSent: 0, skipped: 0, lastGreetingAt: null as string | null, lastError: null as string | null };

  constructor(
    private readonly imvu: ImvuConnection,
    private readonly ai: AiAssistant,
  ) {}

  templates(): WelcomeRow[] {
    return this.welcomeRepo.list();
  }

  /** Handle a participant joining: record the visit, then greet within the rules. */
  async handleJoin(participant: RoomParticipant): Promise<void> {
    if (this.imvu.account && participant.userId === this.imvu.account.userId) return;
    const name = participant.displayName || participant.username || `User ${participant.userId}`;
    const { visitor, returning } = this.visitors.recordJoin({
      userId: participant.userId,
      username: participant.username,
      displayName: participant.displayName,
    });

    if (!settings.welcomeEnabled()) return;
    if (this.pending.has(participant.userId)) return;

    const now = Date.now();
    const lastMemory = this.recentlyGreeted.get(participant.userId) ?? 0;
    if (now - lastMemory < 5 * 60_000) {
      this.stats.skipped += 1;
      return;
    }
    if (visitor.last_greeted_at) {
      const cooldownMs = settings.welcomeCooldownMinutes() * 60_000;
      if (now - new Date(visitor.last_greeted_at).getTime() < cooldownMs) {
        this.stats.skipped += 1;
        logger.debug('welcome', 'Greeting skipped by cooldown', { user: name, cooldownMinutes: settings.welcomeCooldownMinutes() });
        return;
      }
    }

    this.pending.add(participant.userId);
    try {
      // Small delay so the greeting lands after the join animation, like a person would.
      await new Promise((resolve) => setTimeout(resolve, 1_200 + Math.random() * 2_000));
      if (!this.imvu.isOnline()) return;

      let text: string | null = null;
      if (settings.welcomeUseAi()) {
        text = await this.ai.generateWelcome(name, returning);
      }
      if (!text) text = this.pickTemplate(name, returning);

      await this.imvu.sendWelcome(text);
      this.visitors.markGreeted(participant.userId);
      this.recentlyGreeted.set(participant.userId, Date.now());
      this.stats.greetingsSent += 1;
      this.stats.lastGreetingAt = new Date().toISOString();
      this.stats.lastError = null;
      logger.info('welcome', 'Greeted visitor', { user: name, returning, visits: visitor.visits, text });
    } catch (error) {
      this.stats.lastError = error instanceof Error ? error.message : String(error);
      logger.error('welcome', 'Could not send welcome', { message: this.stats.lastError, user: name });
    } finally {
      this.pending.delete(participant.userId);
    }
  }

  pickTemplate(name: string, returning: boolean): string {
    const language = settings.welcomeLanguage();
    const enabled = this.templates().filter((m) => m.enabled === 1);
    const byLanguage = enabled.filter((m) => m.language === language);
    const returningPool = (byLanguage.length ? byLanguage : enabled).filter((m) =>
      /(back|again|return|volviste|wieder|revoir|voltou)/i.test(m.template),
    );
    const pool = returning && returningPool.length > 0 ? returningPool : byLanguage.length ? byLanguage : enabled;
    const chosen = pool.length
      ? settings.welcomeRandom()
        ? (pool[Math.floor(Math.random() * pool.length)] as WelcomeRow).template
        : (pool[0] as WelcomeRow).template
      : FALLBACK;

    return this.render(chosen, name, returning);
  }

  render(template: string, name: string, returning: boolean): string {
    let text = template;
    if (!settings.welcomePersonalize()) {
      text = text
        .replace(/,\s*\{username\}/g, '')
        .replace(/\s*\{username\},\s*/g, ' ')
        .replace(/\{username\}/g, 'friend');
    }
    text = text
      .replace(/\{username\}/g, name)
      .replace(/\{displayname\}/g, name)
      .replace(/\{room\}/g, settings.roomName() || this.imvu.roomInfo?.name || 'the room')
      .replace(/\{count\}/g, String(Math.max(1, this.imvu.participants().length)))
      .replace(/\{returning\}/g, returning ? 'back ' : '')
      .replace(/\s+/g, ' ')
      .trim();
    return text.slice(0, 240);
  }

  snapshot(): Record<string, unknown> {
    return {
      enabled: settings.welcomeEnabled(),
      language: settings.welcomeLanguage(),
      cooldownMinutes: settings.welcomeCooldownMinutes(),
      personalize: settings.welcomePersonalize(),
      random: settings.welcomeRandom(),
      useAi: settings.welcomeUseAi(),
      templates: this.templates(),
      stats: this.stats,
    };
  }
}
