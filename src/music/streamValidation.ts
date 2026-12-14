import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

export interface StreamValidationResult {
  url: string;
  finalUrl: string;
  reachable: boolean;
  https: boolean;
  audioMimeTypeAccepted: boolean;
  audioDataReceived: boolean;
  status: number;
  contentType: string;
  bytesRead: number;
  redirectCount: number;
  errors: string[];
  note: string;
}

const MAX_REDIRECTS = 5;
const TIMEOUT_MS = 8000;
const PRIVATE_RANGES = [
  /^127\./,
  /^10\./,
  /^192\.168\./,
  /^169\.254\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^0\./,
  /^::1$/,
  /^fc/i,
  /^fd/i,
  /^fe80:/i,
];

function isPrivateAddress(address: string): boolean {
  if (address === 'localhost' || address.endsWith('.localhost')) return true;
  if (PRIVATE_RANGES.some((range) => range.test(address))) return true;
  return false;
}

async function resolveHost(hostname: string): Promise<string[]> {
  if (isIP(hostname)) return [hostname];
  try {
    const result = await lookup(hostname, { all: true });
    return result.map((entry) => entry.address);
  } catch {
    return [];
  }
}

async function assertSafeUrl(url: URL): Promise<string | null> {
  if (url.protocol !== 'https:') return 'Only HTTPS stream URLs are allowed.';
  const addresses = await resolveHost(url.hostname);
  if (addresses.length === 0) return 'The hostname could not be resolved.';
  if (addresses.some((address) => isPrivateAddress(address) || isPrivateAddress(url.hostname))) {
    return 'Localhost and private-network destinations are not allowed.';
  }
  return null;
}

async function fetchWithTimeout(url: string, init: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timeout);
  }
}

export async function validateStreamUrl(input: string): Promise<StreamValidationResult> {
  const result: StreamValidationResult = {
    url: input,
    finalUrl: input,
    reachable: false,
    https: false,
    audioMimeTypeAccepted: false,
    audioDataReceived: false,
    status: 0,
    contentType: '',
    bytesRead: 0,
    redirectCount: 0,
    errors: [],
    note: '',
  };

  let current: URL;
  try {
    current = new URL(input);
  } catch {
    result.errors.push('The URL is not valid.');
    result.note = 'The URL is not valid.';
    return result;
  }

  const safeError = await assertSafeUrl(current);
  if (safeError) {
    result.errors.push(safeError);
    result.note = safeError;
    result.https = current.protocol === 'https:';
    return result;
  }
  result.https = true;

  try {
    let response: Response | null = null;
    for (let redirect = 0; redirect <= MAX_REDIRECTS; redirect++) {
      response = await fetchWithTimeout(current.toString(), {
        method: 'GET',
        headers: { Range: 'bytes=0-4095' },
        redirect: 'manual',
      });
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        await response.body?.cancel();
        if (!location) {
          result.errors.push('Redirect response did not include a location.');
          break;
        }
        const next = new URL(location, current);
        const redirectSafe = await assertSafeUrl(next);
        if (redirectSafe) {
          result.errors.push(redirectSafe);
          break;
        }
        if (result.redirectCount >= MAX_REDIRECTS) {
          result.errors.push('Too many redirects.');
          await response.body?.cancel();
          break;
        }
        result.redirectCount += 1;
        current = next;
        continue;
      }
      break;
    }

    if (!response) {
      result.errors.push('No response was received.');
      result.note = 'No response was received.';
      return result;
    }

    result.finalUrl = current.toString();
    result.status = response.status;
    result.contentType = response.headers.get('content-type') || '';
    result.reachable = response.ok || response.status === 206;
    result.audioMimeTypeAccepted = /audio\/mpeg|audio\/mp3/i.test(result.contentType);

    let bytesRead = 0;
    if (response.body) {
      const reader = response.body.getReader();
      try {
        const chunk = await reader.read();
        if (!chunk.done && chunk.value) {
          bytesRead = chunk.value.byteLength;
        }
      } finally {
        await reader.cancel().catch(() => undefined);
      }
    }
    result.bytesRead = bytesRead;
    result.audioDataReceived = bytesRead > 0;

    if (result.errors.length === 0) {
      if (!result.reachable) result.errors.push(`Stream returned HTTP ${result.status}.`);
      if (!result.audioMimeTypeAccepted) result.errors.push('The content type is not audio/mpeg.');
      if (!result.audioDataReceived) result.errors.push('The stream did not return audio data.');
    }

    result.note =
      result.reachable && result.audioMimeTypeAccepted && result.audioDataReceived
        ? `Stream responded with ${result.status} (${result.contentType || 'unknown content type'}) and returned ${bytesRead} byte(s).`
        : result.errors.join(' ') || `Stream returned HTTP ${result.status}.`;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    result.errors.push(message);
    result.note = message;
  }

  return result;
}