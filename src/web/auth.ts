import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { config } from '../config.js';
import { logger } from '../logger.js';
import { SessionRepo } from '../db/repositories.js';
import { randomToken, scryptHash, scryptVerify, sha256 } from '../secrets.js';

export const SESSION_COOKIE = 'imvu_assistant_session';
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;

export interface AuthedRequest extends Request {
  session?: { id: string; csrf: string };
}

const sessions = new SessionRepo();
const attempts = new Map<string, number[]>();

function cookieOptions(): string {
  const secure = config.isProduction || config.publicBaseUrl.startsWith('https://');
  return `Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}${secure ? '; Secure' : ''}`;
}

function readCookie(req: Request, name: string): string | undefined {
  const header = req.headers.cookie;
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) return decodeURIComponent(rest.join('='));
  }
  return undefined;
}

export function checkAdminCredentials(username: string, password: string): boolean {
  if (username !== config.admin.username) return false;
  if (config.admin.passwordHash) return scryptVerify(password, config.admin.passwordHash);
  if (!config.admin.password) return false;
  const a = Buffer.from(password);
  const b = Buffer.from(config.admin.password);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function dashboardConfigured(): boolean {
  return Boolean(config.admin.password || config.admin.passwordHash);
}

/** 8 attempts per 15 minutes per IP. */
function throttled(ip: string): boolean {
  const now = Date.now();
  const windowMs = 15 * 60_000;
  const list = (attempts.get(ip) ?? []).filter((t) => now - t < windowMs);
  attempts.set(ip, list);
  return list.length >= 8;
}

function recordAttempt(ip: string): void {
  const list = attempts.get(ip) ?? [];
  list.push(Date.now());
  attempts.set(ip, list);
}

export function login(req: Request, res: Response): { ok: boolean; error?: string; csrf?: string } {
  const ip = req.ip || 'unknown';
  if (throttled(ip)) return { ok: false, error: 'Too many attempts. Try again in a few minutes.' };
  const { username, password } = (req.body ?? {}) as { username?: string; password?: string };
  if (!dashboardConfigured()) {
    return { ok: false, error: 'No dashboard password is set. Configure ADMIN_PASSWORD or ADMIN_PASSWORD_HASH.' };
  }
  if (typeof username !== 'string' || typeof password !== 'string' || !checkAdminCredentials(username, password)) {
    recordAttempt(ip);
    logger.warn('auth', 'Failed dashboard login', { ip, username: typeof username === 'string' ? username.slice(0, 40) : '' });
    return { ok: false, error: 'Invalid username or password.' };
  }
  attempts.delete(ip);
  const token = randomToken(32);
  const csrf = randomToken(24);
  sessions.purgeExpired();
  sessions.create(sha256(token), csrf, SESSION_TTL_MS, ip);
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=${encodeURIComponent(token)}; ${cookieOptions()}`);
  logger.info('auth', 'Dashboard login', { ip });
  return { ok: true, csrf };
}

export function logout(req: Request, res: Response): void {
  const token = readCookie(req, SESSION_COOKIE);
  if (token) sessions.remove(sha256(token));
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
}

export function authenticate(req: AuthedRequest): { id: string; csrf: string } | null {
  const token = readCookie(req, SESSION_COOKIE);
  if (!token) return null;
  const found = sessions.find(sha256(token));
  if (!found) return null;
  return { id: found.id, csrf: found.csrf };
}

export function requireAuth(req: AuthedRequest, res: Response, next: NextFunction): void {
  const session = authenticate(req);
  if (!session) {
    res.status(401).json({ error: 'Not signed in.' });
    return;
  }
  req.session = session;
  next();
}

/** All mutating dashboard requests must carry the session's CSRF token. */
export function requireCsrf(req: AuthedRequest, res: Response, next: NextFunction): void {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
    next();
    return;
  }
  const header = req.header('x-csrf-token');
  if (!req.session || !header || header !== req.session.csrf) {
    res.status(403).json({ error: 'Invalid or missing CSRF token. Reload the dashboard.' });
    return;
  }
  next();
}

export function sessionInfo(req: AuthedRequest): { authenticated: boolean; csrf?: string } {
  const token = readCookie(req, SESSION_COOKIE);
  if (!token) return { authenticated: false };
  const found = sessions.find(sha256(token));
  if (!found) return { authenticated: false };
  return { authenticated: true, csrf: found.csrf };
}

/** Used by the password-hash helper script. */
export function makePasswordHash(password: string): string {
  return scryptHash(password);
}
