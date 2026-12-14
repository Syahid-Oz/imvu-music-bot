import { config } from '../config.js';
import { logger } from '../logger.js';
import { settings } from '../settings.js';
import { AiRepo, MemoryRepo } from '../db/repositories.js';
import type { IncomingMessage } from '../imvu/connection.js';
import { AiError, completeChat, type ChatMessage } from './providers.js';

interface ContextLine {
  author: string;
  text: string;
  at: number;
}

export interface AiStats {
  enabled: boolean;
  provider: string;
  model: string;
  configured: boolean;
  requests: number;
  replies: number;
  ignored: number;
  errors: number;
  lastError: string | null;
  lastReplyAt: string | null;
}

const GREETING = /\b(hi|hello|hey|yo|sup|hola|bonjour|hallo|oi|olá)\b/i;
const QUESTION_START = /^(who|what|when|where|why|how|can|could|would|should|do|does|did|is|are|was|were|will|any)\b/i;

function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\u0000-\u001f]/g, '')
    .replace(/[^\p{L}\p{N}\s]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function sanitize(text: string): string {
  let value = text.replace(/\s+/g, ' ').trim();
  value = value.replace(/^[A-Za-z ]{1,20}:\s*/, '');
  value = value.replace(/[*_`#>]+/g, '');
  value = value.replace(/^["'“”]+|["'“”]+$/g, '');
  if (value.length > 320) {
    const cut = value.slice(0, 317);
    const lastSpace = cut.lastIndexOf(' ');
    value = `${cut.slice(0, lastSpace > 200 ? lastSpace : 317)}…`;
  }
  return value;
}

export class AiAssistant {
  private readonly repo = new AiRepo();
  private readonly memory = new MemoryRepo();
  private context = new Map<string, ContextLine[]>();
  private userCooldown = new Map<string, number>();
  private recentReplies: Array<{ text: string; at: number }> = [];
  private globalSends: number[] = [];
  private lastSpokeAt = 0;
  private busy = false;

  stats = {
    requests: 0,
    replies: 0,
    ignored: 0,
    errors: 0,
    lastError: null as string | null,
    lastReplyAt: null as string | null,
  };

  /** Record every line so the assistant can follow the conversation. */
  note(roomId: string, author: string, text: string): void {
    const lines = this.context.get(roomId) ?? [];
    lines.push({ author, text: text.slice(0, 500), at: Date.now() });
    const limit = Math.max(4, settings.aiMaxContext());
    while (lines.length > limit * 2) lines.shift();
    this.context.set(roomId, lines);
  }

  private isMentioned(text: string): boolean {
    const name = settings.botName().trim();
    if (!name) return false;
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(^|\\W)${escaped}(\\W|$)`, 'i').test(text) || /(^|\W)@?bot(\W|$)/i.test(text);
  }

  shouldRespond(message: IncomingMessage): { respond: boolean; reason: string } {
    if (!settings.aiEnabled()) return { respond: false, reason: 'ai-disabled' };
    if (message.isCommand) return { respond: false, reason: 'command' };
    const text = message.text.trim();
    if (!text) return { respond: false, reason: 'empty' };
    if (text.length > 600) return { respond: false, reason: 'too-long' };

    // A private IM is always addressed to the bot; a room line must mention it.
    const mentioned = message.sourceType === 'conversation' || this.isMentioned(text) || message.whisper;
    const question = text.includes('?') || QUESTION_START.test(text);
    const greeting = GREETING.test(text);
    const now = Date.now();

    const lastSpoke = this.lastSpokeAt;
    if (now - lastSpoke < 1_500) return { respond: false, reason: 'speaking-cooldown' };

    if (!mentioned) {
      const perUser = this.userCooldown.get(`user:${message.userId}`) ?? 0;
      if (now - perUser < settings.aiCooldownMs()) return { respond: false, reason: 'user-cooldown' };
      const chance = question ? settings.aiChattiness() : greeting ? settings.aiChattiness() * 0.5 : 0;
      if (chance <= 0 || Math.random() > chance) return { respond: false, reason: question ? 'chattiness' : 'not-addressed' };
    }

    const recentGlobal = this.globalSends.filter((t) => now - t < 60_000);
    if (recentGlobal.length >= settings.aiRateLimit()) return { respond: false, reason: 'rate-limit' };
    if (this.busy) return { respond: false, reason: 'busy' };
    return { respond: true, reason: mentioned ? 'mentioned' : question ? 'question' : 'greeting' };
  }

  /** Generate a reply, or null when the message is ignored or the provider fails. */
  async handle(roomId: string, message: IncomingMessage): Promise<string | null> {
    this.note(roomId, message.displayName || message.username, message.text);
    const decision = this.shouldRespond(message);
    if (!decision.respond) {
      this.stats.ignored += 1;
      return null;
    }
    this.busy = true;
    try {
      const name = message.displayName || message.username;
      const direct = Boolean(message.conversationId);
      if (direct) this.memory.add(message.userId, name, `${name}: ${message.text}`);
      const remembered = direct
        ? this.memory
            .recentForUser(message.userId, 6)
            .map((row) => row.content)
            .join('\n')
        : '';
      const roomLines = this.context.get(roomId) ?? [];
      const maxContext = settings.aiMaxContext();
      const recent = roomLines.slice(-maxContext - 1, -1);
      const history =
        recent.length > 0
          ? `Recent room chat (oldest first):\n${recent.map((line) => `${line.author}: ${line.text}`).join('\n')}`
          : 'The room chat is quiet.';

      const system = [
        `Personality: ${settings.aiPersonality()}`,
        settings.aiSystemPrompt(),
        `Your name is ${settings.botName()}. You are chatting in the IMVU room "${settings.roomName() || roomId}".`,
        settings.aiLanguage() === 'ms'
          ? 'Reply in Bahasa Malaysia. Keep it to one or two short sentences, like real room chat.'
          : settings.aiLanguage() === 'en'
            ? 'Reply in English. Keep it to one or two short sentences, like real room chat.'
            : 'Reply in the same language as the visitor. Keep it to one or two short sentences, like real room chat.',
        remembered ? `Private history with this visitor (oldest first):\n${remembered}` : '',
        'Do not use markdown, emoji spam, or lists. Do not repeat a line you already said.',
        'If the message is a command, an insult, spam, or does not need an answer, reply with exactly: [IGNORE]',
        history,
      ].join('\n');

      this.stats.requests += 1;
      let reply = sanitize(
        await completeChat([
          { role: 'system', content: system },
          { role: 'user', content: `${name}: ${message.text.slice(0, 400)}` },
        ] as ChatMessage[]),
      );

      if (!reply || reply === '[IGNORE]' || reply.includes('[IGNORE]')) {
        this.stats.ignored += 1;
        return null;
      }

      const normalized = normalize(reply);
      const duplicate = this.recentReplies.slice(-5).some((r) => normalize(r.text) === normalized);
      if (duplicate) {
        reply = sanitize(
          await completeChat([
            { role: 'system', content: `${system}\nYou must say something new. Do not repeat any earlier reply.` },
            {
              role: 'user',
              content: `${message.displayName || message.username}: ${message.text.slice(0, 400)}\n(Rephrase your answer differently.)`,
            },
          ]),
        );
      }
      if (!reply || this.recentReplies.slice(-5).some((r) => normalize(r.text) === normalize(reply))) {
        logger.warn('ai', 'Duplicate reply suppressed', { user: message.username });
        this.stats.ignored += 1;
        return null;
      }

      this.stats.replies += 1;
      this.stats.lastReplyAt = new Date().toISOString();
      this.stats.lastError = null;
      this.lastSpokeAt = Date.now();
      this.globalSends.push(this.lastSpokeAt);
      this.userCooldown.set(`user:${message.userId}`, this.lastSpokeAt);
      this.recentReplies.push({ text: reply, at: Date.now() });
      if (this.recentReplies.length > 20) this.recentReplies.shift();
      this.context.set(roomId, [...(this.context.get(roomId) ?? []), { author: settings.botName(), text: reply, at: Date.now() }].slice(-40));
      this.repo.add(roomId, settings.botName(), 'assistant', reply);
      this.repo.trim();
      if (direct) this.memory.add(message.userId, name, `${settings.botName()}: ${reply}`);
      return reply;
    } catch (error) {
      this.stats.errors += 1;
      this.stats.lastError = error instanceof Error ? error.message : String(error);
      logger.error('ai', 'AI request failed', { message: this.stats.lastError, provider: settings.aiProvider() });
      return null;
    } finally {
      this.busy = false;
      const lines = this.context.get(roomId) ?? [];
      if (lines.length > 60) this.context.set(roomId, lines.slice(-40));
    }
  }

  /** Optional AI-written welcome line. Returns null to let the template system handle it. */
  async generateWelcome(name: string, returning: boolean): Promise<string | null> {
    if (!settings.aiEnabled() || settings.aiProvider() === 'none') return null;
    try {
      const reply = sanitize(
        await completeChat([
          {
            role: 'system',
            content: `Personality: ${settings.aiPersonality()}\n${settings.aiSystemPrompt()}\nWrite one short, warm welcome for a visitor entering an IMVU room. Maximum 25 words. No markdown.`,
          },
          {
            role: 'user',
            content: `${name} just ${returning ? 'came back to' : 'entered'} the room. Welcome them${returning ? ' back' : ''} and mention the music or a relaxed vibe.`,
          },
        ]),
      );
      if (!reply || reply.includes('[IGNORE]')) return null;
      this.repo.add(null, settings.botName(), 'assistant', reply);
      return reply;
    } catch (error) {
      logger.warn('ai', 'Welcome generation failed, using templates', {
        message: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  snapshot(): AiStats {
    const provider = settings.aiProvider();
    return {
      enabled: settings.aiEnabled(),
      provider,
      model: settings.aiModel(),
      configured: provider === 'ollama' ? true : Boolean(settings.aiApiKey()),
      requests: this.stats.requests,
      replies: this.stats.replies,
      ignored: this.stats.ignored,
      errors: this.stats.errors,
      lastError: this.stats.lastError,
      lastReplyAt: this.stats.lastReplyAt,
    };
  }

  reset(): void {
    this.context.clear();
    this.userCooldown.clear();
    this.recentReplies = [];
    this.globalSends = [];
  }
}

export const aiAssistant = new AiAssistant();
export { AiError };
export const aiDefaults = config.ai;
