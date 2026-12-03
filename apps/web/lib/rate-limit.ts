/**
 * In-process sliding-window rate limiter.
 *
 * Uses a Map<key, number[]> where each value is an array of epoch-second
 * timestamps for recent requests. Expired entries are pruned on each access.
 *
 * This is appropriate for the current single-process standalone deployment
 * (VPS / Pi4). If multi-replica deployment is introduced, swap the store
 * for Redis sorted-set operations (see ADR-008 for details).
 */

import { isIP } from "node:net";
import { logger } from "@/lib/logger";

/* ------------------------------------------------------------------ */
/*  Types                                                              */
/* ------------------------------------------------------------------ */

export interface RateLimitConfig {
  /** Maximum number of requests allowed in the sliding window */
  limit: number;
  /** Window duration in seconds */
  windowSeconds: number;
}

export interface RateLimitResult {
  allowed: boolean;
  /** Requests remaining in current window (0 when denied) */
  remaining: number;
  /** Unix epoch seconds when the window resets for this key */
  resetAt: number;
}

/* ------------------------------------------------------------------ */
/*  In-process store                                                   */
/* ------------------------------------------------------------------ */

const store = new Map<string, number[]>();

// Longest window any caller has used; the background prune keeps hits this old.
// (It used to drop everything older than 15 minutes, so hourly limits reset early.)
let longestWindowSeconds = 15 * 60;

// Periodically prune keys that have had no activity to prevent unbounded growth.
// 10-minute sweep is generous – idle keys naturally shrink on next access too.
const PRUNE_INTERVAL_MS = 10 * 60 * 1000;

let pruneTimer: ReturnType<typeof setInterval> | null = null;

function ensurePruneTimer(): void {
  if (pruneTimer) return;
  pruneTimer = setInterval(() => {
    const nowSeconds = Math.floor(Date.now() / 1000);
    for (const [key, timestamps] of store.entries()) {
      const fresh = timestamps.filter((t) => nowSeconds - t < longestWindowSeconds);
      if (fresh.length === 0) {
        store.delete(key);
      } else {
        store.set(key, fresh);
      }
    }
  }, PRUNE_INTERVAL_MS);
  // Don't block process exit
  if (pruneTimer.unref) pruneTimer.unref();
}

/* ------------------------------------------------------------------ */
/*  Public API                                                         */
/* ------------------------------------------------------------------ */

/**
 * Check and increment the rate-limit counter for `key`.
 *
 * The counter is a sliding window: only requests within the last
 * `windowSeconds` are counted.
 *
 * @param key - Unique key, e.g. `login:${ip}` or `api:${ip}`
 */
export function checkRateLimit(
  key: string,
  config: RateLimitConfig
): RateLimitResult {
  ensurePruneTimer();
  if (config.windowSeconds > longestWindowSeconds) longestWindowSeconds = config.windowSeconds;

  const nowSeconds = Math.floor(Date.now() / 1000);
  const windowStart = nowSeconds - config.windowSeconds;

  // Prune expired + append current
  const prev = (store.get(key) ?? []).filter((t) => t > windowStart);
  prev.push(nowSeconds);
  store.set(key, prev);

  const count = prev.length;
  const allowed = count <= config.limit;
  const remaining = Math.max(0, config.limit - count);
  // Reset time: when the oldest entry in the current window expires
  const oldest = prev[0] ?? nowSeconds;
  const resetAt = oldest + config.windowSeconds;

  return { allowed, remaining, resetAt };
}

/**
 * Report the limiter state for `key` without counting this request.
 * Pair with `checkRateLimit` to count only some outcomes (e.g. failed logins).
 */
export function peekRateLimit(key: string, config: RateLimitConfig): RateLimitResult {
  const nowSeconds = Math.floor(Date.now() / 1000);
  const recent = (store.get(key) ?? []).filter((t) => t > nowSeconds - config.windowSeconds);
  const oldest = recent[0] ?? nowSeconds;
  return {
    allowed: recent.length < config.limit,
    remaining: Math.max(0, config.limit - recent.length),
    resetAt: oldest + config.windowSeconds,
  };
}

/* ------------------------------------------------------------------ */
/*  Client identity                                                    */
/* ------------------------------------------------------------------ */

/**
 * The tunnel's cloudflared container on the `tunnel_edge` network (see
 * ~/docker/CLAUDE.md). Only a request whose proxy peer is in this list may
 * name the client through CF-Connecting-IP.
 */
const DEFAULT_TRUSTED_PROXY_CIDRS = "172.30.10.2/32";

function ipv4ToInt(ip: string): number | null {
  if (isIP(ip) !== 4) return null;
  return ip.split(".").reduce((n, part) => (n << 8) + Number(part), 0) >>> 0;
}

function inCidr(ip: string, cidr: string): boolean {
  const [base, bitsText] = cidr.trim().split("/");
  const bits = bitsText === undefined ? 32 : Number(bitsText);
  const ipInt = ipv4ToInt(ip);
  const baseInt = ipv4ToInt(base ?? "");
  if (ipInt === null || baseInt === null || !Number.isInteger(bits) || bits < 0 || bits > 32) return false;
  const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
  return (ipInt & mask) === (baseInt & mask);
}

function isTrustedProxy(ip: string): boolean {
  const cidrs = (process.env.TRUSTED_PROXY_CIDRS || DEFAULT_TRUSTED_PROXY_CIDRS).split(",");
  return cidrs.some((cidr) => cidr.trim() !== "" && inCidr(ip, cidr));
}

let lastUnknownWarnMs = 0;

/**
 * Rate-limit key for the client behind this request.
 *
 * nginx-proxy-manager overwrites X-Real-IP with its socket peer. Tunnel traffic
 * reaches NPM from cloudflared, so for that one peer the real client is the
 * CF-Connecting-IP the Cloudflare edge set. Anyone else (LAN, direct hits on
 * NPM's published ports) is keyed on their own address, whatever headers they
 * send. X-Forwarded-For is client-controlled and never read.
 */
export function clientKey(request: Request): string {
  const peer = request.headers.get("x-real-ip")?.trim();
  if (!peer) {
    const now = Date.now();
    if (now - lastUnknownWarnMs > 60_000) {
      lastUnknownWarnMs = now;
      logger.warn("Rate limit: request without X-Real-IP; using the shared \"unknown\" key", {
        path: safePath(request.url),
      });
    }
    return "unknown";
  }
  if (isTrustedProxy(peer)) {
    const cf = request.headers.get("cf-connecting-ip")?.trim();
    if (cf && isIP(cf)) return cf;
  }
  return peer;
}

function safePath(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return "";
  }
}

/** Client IP for rate limiting; same rule as `clientKey`. */
export function getClientIp(request: Request): string {
  return clientKey(request);
}

/* ------------------------------------------------------------------ */
/*  Preset rate-limit configurations                                  */
/* ------------------------------------------------------------------ */

/** Login endpoint: 5 attempts per 15 minutes per IP */
export const LOGIN_RATE_LIMIT: RateLimitConfig = {
  limit: 5,
  windowSeconds: 15 * 60,
};

/** Sensitive mutations (transitions, payments): 30 requests/minute per IP */
export const SENSITIVE_RATE_LIMIT: RateLimitConfig = {
  limit: 30,
  windowSeconds: 60,
};

/** General API: 120 requests/minute per IP */
export const GENERAL_RATE_LIMIT: RateLimitConfig = {
  limit: 120,
  windowSeconds: 60,
};

/** Owner alert: more than 20 failed logins on one account in an hour. */
export const LOGIN_BURST_ALERT_LIMIT: RateLimitConfig = {
  limit: 20,
  windowSeconds: 60 * 60,
};

/**
 * Count a failed login against the account it targeted. Returns true exactly
 * when an owner alert should go out now: past LOGIN_BURST_ALERT_LIMIT, at most
 * once an hour. Synchronous on purpose: the "alerted" mark is recorded before
 * the caller awaits the send, so two failures crossing the line together send
 * one alert. Never blocks a login.
 */
export function shouldAlertLoginBurst(accountKey: string): boolean {
  if (checkRateLimit(`login-burst:${accountKey}`, LOGIN_BURST_ALERT_LIMIT).allowed) return false;
  return checkRateLimit(`login-burst-alerted:${accountKey}`, { limit: 1, windowSeconds: 60 * 60 }).allowed;
}

/** Portal sign-in links: 5 per hour per recipient email or phone */
export const RECIPIENT_SEND_LIMIT: RateLimitConfig = {
  limit: 5,
  windowSeconds: 60 * 60,
};

/** Public booking form: 10 submissions per hour per IP */
export const BOOKING_RATE_LIMIT: RateLimitConfig = {
  limit: 10,
  windowSeconds: 60 * 60,
};

/* ------------------------------------------------------------------ */
/*  Test helpers                                                       */
/* ------------------------------------------------------------------ */

/** Clear the in-process store. Test use only. */
export function _resetStore(): void {
  store.clear();
}
