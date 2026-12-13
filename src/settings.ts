import { EventEmitter } from 'node:events';
import { config } from './config.js';
import { SettingsRepo } from './db/index.js';
import { decryptSecret, encryptSecret } from './secrets.js';

/**
 * Runtime settings: database values override the .env defaults.
 * Secrets (the AI API key) are stored encrypted and never returned in clear text.
 */
export class Settings extends EventEmitter {
  private readonly repo = new SettingsRepo();

  private str(key: string, fallback: string): string {
    return this.repo.get(key) ?? fallback;
  }

  private num(key: string, fallback: number): number {
    const raw = this.repo.get(key);
    const n = raw === undefined ? NaN : Number(raw);
    return Number.isFinite(n) ? n : fallback;
  }

  private flag(key: string, fallback: boolean): boolean {
    const raw = this.repo.get(key);
    if (raw === undefined) return fallback;
    return raw === 'true' || raw === '1';
  }

  botName(): string {
    return this.str('bot.name', config.imvu.botName);
  }
  prefix(): string {
    return this.str('bot.prefix', config.imvu.prefix);
  }
  ownerId(): string {
    return this.str('imvu.ownerId', config.imvu.ownerId);
  }

  imvuEnabled(): boolean {
    return this.flag('imvu.enabled', config.imvu.enabled);
  }
  imvuAutoJoin(): boolean {
    return this.flag('imvu.autoJoin', config.imvu.autoJoin);
  }
  roomId(): string {
    return this.str('imvu.roomId', config.imvu.roomId);
  }
  roomName(): string {
    return this.str('imvu.roomName', config.imvu.roomName);
  }

  welcomeEnabled(): boolean {
    return this.flag('welcome.enabled', true);
  }
  welcomeCooldownMinutes(): number {
    return Math.max(0, this.num('welcome.cooldownMinutes', 60));
  }
  welcomeLanguage(): string {
    return this.str('welcome.language', 'en');
  }
  welcomePersonalize(): boolean {
    return this.flag('welcome.personalize', true);
  }
  welcomeRandom(): boolean {
    return this.flag('welcome.random', true);
  }
  welcomeUseAi(): boolean {
    return this.flag('welcome.useAi', false);
  }

  aiEnabled(): boolean {
    return this.flag('ai.enabled', config.ai.enabled);
  }
  aiProvider(): 'openai' | 'ollama' | 'none' {
    const value = this.str('ai.provider', config.ai.provider);
    return value === 'ollama' || value === 'none' ? value : 'openai';
  }
  aiBaseUrl(): string {
    if (this.aiProvider() === 'ollama' && !this.repo.get('ai.baseUrl')) return config.ai.ollamaUrl;
    return this.str('ai.baseUrl', config.ai.baseUrl).replace(/\/$/, '');
  }
  aiModel(): string {
    return this.str('ai.model', config.ai.model);
  }
  aiTemperature(): number {
    return Math.min(2, Math.max(0, this.num('ai.temperature', config.ai.temperature)));
  }
  aiMaxContext(): number {
    return Math.min(40, Math.max(0, Math.round(this.num('ai.maxContext', config.ai.maxContext))));
  }
  aiChattiness(): number {
    return Math.min(1, Math.max(0, this.num('ai.chattiness', config.ai.chattiness)));
  }
  aiLanguage(): string {
    return this.str('ai.language', 'auto');
  }
  aiPersonality(): string {
    return this.str('ai.personality', config.ai.personality);
  }
  aiCooldownMs(): number {
    return Math.max(0, this.num('ai.cooldownMs', config.ai.cooldownMs));
  }
  aiRateLimit(): number {
    return Math.max(1, Math.round(this.num('ai.rateLimit', config.ai.rateLimitPerMinute)));
  }
  aiSystemPrompt(): string {
    return this.str('ai.systemPrompt', config.ai.systemPrompt);
  }
  aiApiKey(): string {
    const stored = this.repo.get('ai.apiKey');
    if (stored) return decryptSecret(stored);
    return config.ai.apiKey;
  }
  aiKeyHint(): string {
    const key = this.aiApiKey();
    if (!key) return '';
    return `${key.slice(0, 3)}…${key.slice(-4)}`;
  }
  setAiApiKey(key: string): void {
    if (!key) this.repo.delete('ai.apiKey');
    else this.repo.set('ai.apiKey', encryptSecret(key.trim()));
    this.emit('change', 'ai.apiKey');
  }

  musicEnabled(): boolean {
    return this.flag('music.enabled', config.music.enabled);
  }
  musicMode(): 'radio' | 'local' {
    return this.str('music.mode', config.music.mode) === 'local' ? 'local' : 'radio';
  }
  musicVolume(): number {
    return Math.min(200, Math.max(0, Math.round(this.num('music.volume', config.music.defaultVolume))));
  }
  musicAutoPush(): boolean {
    return this.flag('music.autoPushRadio', config.music.autoPushRadio);
  }
  musicPublicStreamUrl(): string {
    return this.str('music.publicStreamUrl', config.music.publicStreamUrl).replace(/\/$/, '');
  }

  /** Apply a validated patch from the dashboard. Empty values clear an override. */
  update(patch: Record<string, unknown>): void {
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined || value === null) continue;
      if (!(key in SETTING_SPECS)) continue;
      if (typeof value === 'string' && value.trim() === '') {
        this.repo.delete(key);
        this.emit('change', key);
        continue;
      }
      this.repo.set(key, String(value));
      this.emit('change', key);
    }
  }

  snapshot(): Record<string, unknown> {
    return {
      bot: { name: this.botName(), prefix: this.prefix(), ownerId: this.ownerId() },
      imvu: {
        enabled: this.imvuEnabled(),
        autoJoin: this.imvuAutoJoin(),
        roomId: this.roomId(),
        roomName: this.roomName(),
        username: config.imvu.username,
      },
      welcome: {
        enabled: this.welcomeEnabled(),
        cooldownMinutes: this.welcomeCooldownMinutes(),
        language: this.welcomeLanguage(),
        personalize: this.welcomePersonalize(),
        random: this.welcomeRandom(),
        useAi: this.welcomeUseAi(),
      },
      ai: {
        enabled: this.aiEnabled(),
        provider: this.aiProvider(),
        baseUrl: this.aiBaseUrl(),
        model: this.aiModel(),
        temperature: this.aiTemperature(),
        maxContext: this.aiMaxContext(),
        chattiness: this.aiChattiness(),
        language: this.aiLanguage(),
        personality: this.aiPersonality(),
        cooldownMs: this.aiCooldownMs(),
        rateLimit: this.aiRateLimit(),
        systemPrompt: this.aiSystemPrompt(),
        apiKeyHint: this.aiKeyHint(),
        hasApiKey: Boolean(this.aiApiKey()),
      },
      music: {
        enabled: this.musicEnabled(),
        mode: this.musicMode(),
        volume: this.musicVolume(),
        autoPushRadio: this.musicAutoPush(),
        publicStreamUrl: this.musicPublicStreamUrl(),
      },
    };
  }
}

/** Whitelisted setting keys. Anything else from the dashboard is ignored. */
export const SETTING_SPECS: Record<string, 'string' | 'number' | 'boolean' | 'secret'> = {
  'bot.name': 'string',
  'bot.prefix': 'string',
  'imvu.ownerId': 'string',
  'imvu.enabled': 'boolean',
  'imvu.autoJoin': 'boolean',
  'imvu.roomId': 'string',
  'imvu.roomName': 'string',
  'welcome.enabled': 'boolean',
  'welcome.cooldownMinutes': 'number',
  'welcome.language': 'string',
  'welcome.personalize': 'boolean',
  'welcome.random': 'boolean',
  'welcome.useAi': 'boolean',
  'ai.enabled': 'boolean',
  'ai.provider': 'string',
  'ai.baseUrl': 'string',
  'ai.model': 'string',
  'ai.temperature': 'number',
  'ai.maxContext': 'number',
  'ai.chattiness': 'number',
  'ai.language': 'string',
  'ai.personality': 'string',
  'ai.cooldownMs': 'number',
  'ai.rateLimit': 'number',
  'ai.systemPrompt': 'string',
  'ai.apiKey': 'secret',
  'music.enabled': 'boolean',
  'music.mode': 'string',
  'music.volume': 'number',
  'music.autoPushRadio': 'boolean',
  'music.publicStreamUrl': 'string',
};

export const settings = new Settings();
