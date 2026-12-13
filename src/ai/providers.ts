import { settings } from '../settings.js';
import { logger } from '../logger.js';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export class AiError extends Error {
  readonly provider: string;
  constructor(provider: string, message: string) {
    super(message);
    this.name = 'AiError';
    this.provider = provider;
  }
}

const TIMEOUT_MS = 30_000;

async function postJson(url: string, body: unknown, headers: Record<string, string>): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const text = await response.text();
    if (!response.ok) {
      throw new AiError(url, `HTTP ${response.status}: ${text.slice(0, 300)}`);
    }
    try {
      return JSON.parse(text);
    } catch {
      throw new AiError(url, 'The AI endpoint returned a non-JSON response.');
    }
  } catch (error) {
    if (error instanceof AiError) throw error;
    if (error instanceof Error && error.name === 'AbortError') throw new AiError(url, 'The AI request timed out after 30s.');
    throw new AiError(url, error instanceof Error ? error.message : String(error));
  } finally {
    clearTimeout(timer);
  }
}

/** OpenAI-compatible /chat/completions (OpenAI, Groq, OpenRouter, LM Studio, vLLM, …). */
export async function openAiChat(messages: ChatMessage[]): Promise<string> {
  const baseUrl = settings.aiBaseUrl();
  const apiKey = settings.aiApiKey();
  if (!apiKey && !/localhost|127\.0\.0\.1|0\.0\.0\.0/.test(baseUrl)) {
    throw new AiError('openai', 'No API key is set for the OpenAI-compatible provider.');
  }
  const payload = {
    model: settings.aiModel(),
    messages,
    temperature: settings.aiTemperature(),
    max_tokens: 220,
  };
  const data = (await postJson(
    `${baseUrl}/chat/completions`,
    payload,
    apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
  )) as { choices?: Array<{ message?: { content?: string } }> };
  const content = data.choices?.[0]?.message?.content?.trim();
  if (!content) throw new AiError('openai', 'The AI provider returned an empty response.');
  return content;
}

/** Local Ollama via /api/chat. */
export async function ollamaChat(messages: ChatMessage[]): Promise<string> {
  const baseUrl = settings.aiBaseUrl();
  const data = (await postJson(
    `${baseUrl}/api/chat`,
    {
      model: settings.aiModel(),
      messages,
      stream: false,
      options: { temperature: settings.aiTemperature() },
    },
    {},
  )) as { message?: { content?: string } };
  const content = data.message?.content?.trim();
  if (!content) throw new AiError('ollama', 'Ollama returned an empty response.');
  return content;
}

export async function completeChat(messages: ChatMessage[]): Promise<string> {
  const provider = settings.aiProvider();
  if (provider === 'none') throw new AiError('none', 'The AI provider is set to none.');
  logger.debug('ai', 'Request', { provider, model: settings.aiModel(), messages: messages.length });
  if (provider === 'ollama') return ollamaChat(messages);
  return openAiChat(messages);
}
