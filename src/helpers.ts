import { z } from "zod";
import type { TradeHistoryTrade, TradeOfferDescription } from "./steam-client.js";
import {
  TimeoutError,
  RateLimitError,
  AuthError,
  NotFoundError,
  BadRequestError,
  UpstreamError,
} from "./steam-client.js";

// Security: Validate Steam ID format (17-digit numeric string for 64-bit Steam IDs)
export const STEAM_ID_REGEX = /^[0-9]{17}$/;

export function isValidSteamId(steamId: string): boolean {
  return STEAM_ID_REGEX.test(steamId);
}

export function resolveSteamId(
  providedId: string | undefined,
  defaultSteamId: string | undefined
): string {
  const steamId = providedId || defaultSteamId;
  if (!steamId) {
    throw new Error("No Steam ID provided and STEAM_ID environment variable not set");
  }
  if (!isValidSteamId(steamId)) {
    throw new Error("Invalid Steam ID format. Must be a 17-digit numeric string.");
  }
  return steamId;
}


// Security: Validate vanity URL format (alphanumeric, underscores, hyphens only)
const VANITY_URL_REGEX = /^[a-zA-Z0-9_-]{1,32}$/;

export function isValidVanityUrl(vanityUrl: string): boolean {
  return VANITY_URL_REGEX.test(vanityUrl);
}

// Security: Validate IP address format and block private/internal ranges
const IPV4_REGEX = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(:\d{1,5})?$/;

export function isPrivateIp(ip: string): boolean {
  const ipWithoutPort = ip.split(':')[0];
  const parts = ipWithoutPort.split('.').map(Number);

  if (parts.length !== 4 || parts.some(p => p < 0 || p > 255)) {
    return true; // Invalid IP, treat as blocked
  }

  // Block private ranges (RFC 1918) and special addresses
  const [a, b, c, d] = parts;

  // 10.0.0.0/8 - Private
  if (a === 10) return true;
  // 172.16.0.0/12 - Private
  if (a === 172 && b >= 16 && b <= 31) return true;
  // 192.168.0.0/16 - Private
  if (a === 192 && b === 168) return true;
  // 127.0.0.0/8 - Loopback
  if (a === 127) return true;
  // 0.0.0.0/8 - Current network
  if (a === 0) return true;
  // 169.254.0.0/16 - Link-local
  if (a === 169 && b === 254) return true;
  // 224.0.0.0/4 - Multicast
  if (a >= 224 && a <= 239) return true;
  // 240.0.0.0/4 - Reserved
  if (a >= 240) return true;

  return false;
}

export function isValidServerAddress(address: string): boolean {
  // Must match IP:port or just IP format
  if (!IPV4_REGEX.test(address)) {
    return false;
  }
  // Block private/internal IP ranges (SSRF protection)
  if (isPrivateIp(address)) {
    return false;
  }
  return true;
}

// Security: Sanitize error messages to avoid information disclosure
export function sanitizeErrorMessage(error: unknown): string {
  // Typed errors from the client carry a known, safe, actionable message.
  if (error instanceof TimeoutError) {
    return "Steam API timed out. This is usually transient — please try again.";
  }
  if (error instanceof RateLimitError) {
    return "Rate limited by Steam. This is transient — please wait a moment and try again.";
  }
  if (error instanceof AuthError) {
    return "Authorization error: Check API key or profile privacy settings";
  }
  if (error instanceof BadRequestError) {
    return "Steam rejected the request. Check the parameters (for example, the app may have no stats or achievements).";
  }
  if (error instanceof NotFoundError) {
    return "Not found: The requested resource does not exist";
  }
  if (error instanceof UpstreamError) {
    return "Steam API temporarily unavailable. Please try again later";
  }
  if (error instanceof Error) {
    // Remove potentially sensitive information from error messages
    const message = error.message;
    // Filter out stack traces and internal paths
    if (message.includes('ENOTFOUND') || message.includes('ECONNREFUSED')) {
      return "Network error: Unable to reach Steam API";
    }
    if (message.includes('401') || message.includes('403')) {
      return "Authorization error: Check API key or profile privacy settings";
    }
    if (message.includes('404')) {
      return "Not found: The requested resource does not exist";
    }
    if (message.includes('429')) {
      return "Rate limited: Too many requests. Please try again later";
    }
    if (message.includes('500') || message.includes('502') || message.includes('503')) {
      return "Steam API temporarily unavailable. Please try again later";
    }
    // Return the message if it appears safe (no paths or sensitive data)
    if (!message.includes('/') && !message.includes('\\') && message.length < 200) {
      return message;
    }
    return "An error occurred while processing your request";
  }
  return "Unknown error";
}

const baseSteamIdSchema = z.string().regex(STEAM_ID_REGEX, "Must be a 17-digit Steam ID");

export const steamIdSchema = baseSteamIdSchema
  .optional()
  .describe("64-bit Steam ID (optional if STEAM_ID env var is set)");

// Same validation, but required (no STEAM_ID env default).
export const requiredSteamIdSchema = baseSteamIdSchema.describe("64-bit Steam ID");

export const languageSchema = z
  .string()
  .regex(/^[a-z_]+$/, "Must be a lowercase Steam language name, e.g. english")
  .optional()
  .default("english")
  .describe("Steam language name for localized text (default english)");

export const countryCodeSchema = z
  .string()
  .regex(/^[A-Za-z]{2}$/, "Must be a two-letter country code, e.g. US")
  .optional()
  .default("US")
  .describe("Two-letter country code for regional data (default US)");

// Helper to convert persona state to readable string
export function getPersonaState(state: number): string {
  const states: Record<number, string> = {
    0: "Offline",
    1: "Online",
    2: "Busy",
    3: "Away",
    4: "Snooze",
    5: "Looking to trade",
    6: "Looking to play",
  };
  return states[state] ?? "Unknown";
}

// Helper to convert 32-bit account ID to 64-bit Steam ID
export const STEAM_ID_BASE = BigInt("76561197960265728");
export function accountIdToSteamId(accountId: number): string {
  return (STEAM_ID_BASE + BigInt(accountId)).toString();
}

// Pagination: apply offset/limit to an array and report pre-slice totals so the
// model can decide whether to keep paging. `has_more` is true when more items
// remain after the returned page.
export interface Page<T> {
  page: T[];
  total: number;
  returned: number;
  offset: number;
  has_more: boolean;
}
export function paginate<T>(items: T[], offset: number, limit: number): Page<T> {
  const total = items.length;
  const page = items.slice(offset, offset + limit);
  return {
    page,
    total,
    returned: page.length,
    offset,
    has_more: offset + page.length < total,
  };
}

// Zod fragments shared by all paginated tools for a consistent convention.
export const offsetSchema = z
  .number()
  .int()
  .min(0)
  .optional()
  .default(0)
  .describe("Number of items to skip for pagination");
export function limitSchema(def: number, max = 200) {
  return z
    .number()
    .int()
    .min(1)
    .max(max)
    .optional()
    .default(def)
    .describe(`Max items to return (default ${def}, max ${max})`);
}

// Annotations for read-only tools that call out to Steam.
export const READ_ONLY_ANNOTATIONS = { readOnlyHint: true, openWorldHint: true } as const;

// MCP text-content result shape returned by every tool handler.
export type ToolResult = {
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
};

// Wrap a tool handler so any thrown error becomes a sanitized isError result
// instead of crashing the handler / leaking internals.
export function withErrorHandling<A extends unknown[]>(
  fn: (...args: A) => Promise<ToolResult>
): (...args: A) => Promise<ToolResult> {
  return async (...args: A): Promise<ToolResult> => {
    try {
      return await fn(...args);
    } catch (error) {
      return {
        content: [{ type: "text", text: sanitizeErrorMessage(error) }],
        isError: true,
      };
    }
  };
}

// Helper to emit a JSON text result.
export function jsonResult(data: unknown): ToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
  };
}

// Helper for parallel processing with a concurrency limit. A fixed pool of
// workers pulls the next index from a shared counter; results keep input order
// and null results are dropped. Rejects with the first worker error.
export async function parallelMap<T, R>(
  items: T[],
  fn: (item: T) => Promise<R | null>,
  concurrency: number
): Promise<R[]> {
  const results: Array<R | null> = new Array(items.length).fill(null);
  let next = 0;
  let failed = false;

  const worker = async (): Promise<void> => {
    while (!failed && next < items.length) {
      const index = next++;
      try {
        results[index] = await fn(items[index]);
      } catch (error) {
        failed = true; // stop the other workers from starting new items
        throw error;
      }
    }
  };

  const poolSize = Math.max(1, Math.min(concurrency, items.length));
  await Promise.all(Array.from({ length: poolSize }, worker));
  return results.filter((r): r is R => r !== null);
}

// True for errors that mean "we could not check", as opposed to "the game has
// no achievements" (rate limits, timeouts, Steam 5xx / status-less upstream errors).
export function isScanFailure(error: unknown): boolean {
  if (error instanceof RateLimitError || error instanceof TimeoutError) return true;
  if (error instanceof UpstreamError) return error.status === undefined || error.status >= 500;
  return false;
}

export const INCOMPLETE_SUMMARY_NOTE =
  "Some games could not be checked (rate limiting or Steam errors); results may be incomplete. Try again later or pass fewer app_ids.";

export const INCOMPLETE_SCAN_NOTE =
  "Some games could not be checked (rate limiting or Steam errors); results may be incomplete. Try again later or lower max_games.";

// Trade offer state mapping
export const TRADE_OFFER_STATES: Record<number, string> = {
  1: "Invalid",
  2: "Active",
  3: "Accepted",
  4: "Countered",
  5: "Expired",
  6: "Canceled",
  7: "Declined",
  8: "InvalidItems",
  9: "CreatedNeedsConfirmation",
  10: "CanceledBySecondFactor",
  11: "InEscrow",
};

// Missing or zero timestamps mean "unknown", not the 1970 epoch.
export const iso = (sec: number | undefined): string | null =>
  sec ? new Date(sec * 1000).toISOString() : null;

export function findDescription(
  item: { classid?: string; instanceid?: string },
  descriptions: TradeOfferDescription[]
): TradeOfferDescription | undefined {
  return (
    descriptions.find(
      (d) => String(d.classid) === String(item.classid) && String(d.instanceid) === String(item.instanceid)
    ) ?? descriptions.find((d) => String(d.classid) === String(item.classid))
  );
}

// Add name / market_hash_name to trade assets, matching descriptions by
// classid+instanceid and falling back to classid alone.
export function describeTradeItems(
  items: unknown[] | undefined,
  descriptions: TradeOfferDescription[]
): unknown[] {
  return (items ?? []).map((item) => {
    const it = item as { classid?: string; instanceid?: string };
    if (it.classid === undefined) return item;
    const match = findDescription(it, descriptions);
    if (!match) return item;
    return {
      ...(item as object),
      ...(match.name !== undefined ? { name: match.name } : {}),
      ...(match.market_hash_name !== undefined ? { market_hash_name: match.market_hash_name } : {}),
    };
  });
}

// Fields shared by get_trade_history and get_trade_status.
export function shapeHistoryTrade(trade: TradeHistoryTrade) {
  return {
    trade_id: trade.tradeid,
    partner_steam_id: trade.steamid_other,
    time: iso(trade.time_init),
    status: trade.status,
    items_given: trade.assets_given?.length ?? 0,
    items_received: trade.assets_received?.length ?? 0,
  };
}
