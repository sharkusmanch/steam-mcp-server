import { describe, it, expect, vi, afterEach } from "vitest";
import {
  resolveSteamId,
  isValidVanityUrl,
  isPrivateIp,
  isValidServerAddress,
  sanitizeErrorMessage,
  paginate,
  accountIdToSteamId,
  getPersonaState,
  withErrorHandling,
  jsonResult,
  offsetSchema,
  limitSchema,
  parallelMap,
  isScanFailure,
} from "./helpers.js";
import {
  TimeoutError,
  RateLimitError,
  AuthError,
  NotFoundError,
  UpstreamError,
  BadRequestError,
} from "./steam-client.js";

const ID_A = "76561198000000000";
const ID_B = "76561198000000001";

describe("resolveSteamId", () => {
  it("prefers the provided id over the default", () => {
    expect(resolveSteamId(ID_A, ID_B)).toBe(ID_A);
  });

  it("falls back to the default", () => {
    expect(resolveSteamId(undefined, ID_B)).toBe(ID_B);
  });

  it("throws the exact error when neither is set", () => {
    expect(() => resolveSteamId(undefined, undefined)).toThrow(
      "No Steam ID provided and STEAM_ID environment variable not set"
    );
  });

  it("throws the exact error for an invalid id", () => {
    expect(() => resolveSteamId("12345", undefined)).toThrow(
      "Invalid Steam ID format. Must be a 17-digit numeric string."
    );
  });
});

describe("isValidVanityUrl", () => {
  it("accepts alphanumerics, underscore and hyphen", () => {
    expect(isValidVanityUrl("my_Vanity-name1")).toBe(true);
  });

  it("accepts exactly 32 chars and rejects 33", () => {
    expect(isValidVanityUrl("a".repeat(32))).toBe(true);
    expect(isValidVanityUrl("a".repeat(33))).toBe(false);
  });

  it("rejects empty and illegal characters", () => {
    expect(isValidVanityUrl("")).toBe(false);
    expect(isValidVanityUrl("bad name")).toBe(false);
    expect(isValidVanityUrl("bad/name")).toBe(false);
    expect(isValidVanityUrl("bad.name")).toBe(false);
  });
});

describe("isPrivateIp", () => {
  it.each([
    "10.0.0.0",
    "10.255.255.255",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.1.1",
    "127.0.0.1",
    "0.0.0.0",
    "169.254.1.1",
    "224.0.0.1",
    "239.255.255.255",
    "240.0.0.1",
    "255.255.255.255",
    "256.1.1.1",
  ])("blocks %s", (ip) => {
    expect(isPrivateIp(ip)).toBe(true);
  });

  it.each(["9.255.255.255", "11.0.0.0", "172.15.0.1", "172.32.0.1", "192.167.1.1", "8.8.8.8"])(
    "allows public %s",
    (ip) => {
      expect(isPrivateIp(ip)).toBe(false);
    }
  );

  it("ignores a port suffix", () => {
    expect(isPrivateIp("8.8.8.8:27015")).toBe(false);
    expect(isPrivateIp("10.0.0.1:27015")).toBe(true);
  });

  it("treats malformed input as blocked", () => {
    expect(isPrivateIp("1.2.3")).toBe(true);
    expect(isPrivateIp("1.2.3.4.5")).toBe(true);
  });
});

describe("isValidServerAddress", () => {
  it("accepts a public IP with and without port", () => {
    expect(isValidServerAddress("8.8.8.8")).toBe(true);
    expect(isValidServerAddress("8.8.8.8:27015")).toBe(true);
  });

  it("rejects private addresses", () => {
    expect(isValidServerAddress("192.168.1.1")).toBe(false);
    expect(isValidServerAddress("10.0.0.1:27015")).toBe(false);
  });

  it("rejects garbage", () => {
    expect(isValidServerAddress("not-an-ip")).toBe(false);
    expect(isValidServerAddress("example.com:27015")).toBe(false);
    expect(isValidServerAddress("")).toBe(false);
    expect(isValidServerAddress("1.2.3.4:123456")).toBe(false);
    expect(isValidServerAddress("256.1.1.1")).toBe(false);
  });
});

describe("sanitizeErrorMessage", () => {
  it("maps each typed error", () => {
    expect(sanitizeErrorMessage(new TimeoutError())).toBe(
      "Steam API timed out. This is usually transient — please try again."
    );
    expect(sanitizeErrorMessage(new RateLimitError())).toBe(
      "Rate limited by Steam. This is transient — please wait a moment and try again."
    );
    expect(sanitizeErrorMessage(new AuthError())).toBe(
      "Authorization error: Check API key or profile privacy settings"
    );
    expect(sanitizeErrorMessage(new NotFoundError())).toBe(
      "Not found: The requested resource does not exist"
    );
    expect(sanitizeErrorMessage(new UpstreamError(503))).toBe(
      "Steam API temporarily unavailable. Please try again later"
    );
  });

  it("maps BadRequestError", () => {
    expect(sanitizeErrorMessage(new BadRequestError())).toBe(
      "Steam rejected the request. Check the parameters (for example, the app may have no stats or achievements)."
    );
  });

  it("does not treat BadRequestError as a scan failure", () => {
    expect(isScanFailure(new BadRequestError())).toBe(false);
  });

  it("maps network errors", () => {
    expect(sanitizeErrorMessage(new Error("getaddrinfo ENOTFOUND api.steampowered.com"))).toBe(
      "Network error: Unable to reach Steam API"
    );
    expect(sanitizeErrorMessage(new Error("connect ECONNREFUSED"))).toBe(
      "Network error: Unable to reach Steam API"
    );
  });

  it("maps status codes embedded in generic errors", () => {
    expect(sanitizeErrorMessage(new Error("HTTP 401"))).toBe(
      "Authorization error: Check API key or profile privacy settings"
    );
    expect(sanitizeErrorMessage(new Error("HTTP 403"))).toBe(
      "Authorization error: Check API key or profile privacy settings"
    );
    expect(sanitizeErrorMessage(new Error("HTTP 404"))).toBe(
      "Not found: The requested resource does not exist"
    );
    expect(sanitizeErrorMessage(new Error("HTTP 429"))).toBe(
      "Rate limited: Too many requests. Please try again later"
    );
    expect(sanitizeErrorMessage(new Error("HTTP 503"))).toBe(
      "Steam API temporarily unavailable. Please try again later"
    );
  });

  it("passes a safe message through", () => {
    expect(sanitizeErrorMessage(new Error("Inventory is private"))).toBe("Inventory is private");
  });

  it("hides messages containing a path separator", () => {
    const generic = "An error occurred while processing your request";
    expect(sanitizeErrorMessage(new Error("failed at /etc/passwd"))).toBe(generic);
    expect(sanitizeErrorMessage(new Error("failed at C:\\temp\\x"))).toBe(generic);
  });

  it("hides messages of 200 chars or more", () => {
    const generic = "An error occurred while processing your request";
    expect(sanitizeErrorMessage(new Error("x".repeat(199)))).toBe("x".repeat(199));
    expect(sanitizeErrorMessage(new Error("x".repeat(200)))).toBe(generic);
  });

  it("returns Unknown error for non-Error values", () => {
    expect(sanitizeErrorMessage("boom")).toBe("Unknown error");
    expect(sanitizeErrorMessage(undefined)).toBe("Unknown error");
    expect(sanitizeErrorMessage({ message: "x" })).toBe("Unknown error");
  });
});

describe("paginate", () => {
  const items = [1, 2, 3, 4, 5];

  it("returns the first page with has_more", () => {
    expect(paginate(items, 0, 2)).toEqual({
      page: [1, 2],
      total: 5,
      returned: 2,
      offset: 0,
      has_more: true,
    });
  });

  it("returns a partial last page with has_more false", () => {
    expect(paginate(items, 4, 2)).toEqual({
      page: [5],
      total: 5,
      returned: 1,
      offset: 4,
      has_more: false,
    });
  });

  it("has_more is false when the page ends exactly at the total", () => {
    expect(paginate(items, 3, 2).has_more).toBe(false);
  });

  it("returns an empty page when offset is past the end", () => {
    expect(paginate(items, 10, 2)).toEqual({
      page: [],
      total: 5,
      returned: 0,
      offset: 10,
      has_more: false,
    });
  });
});

describe("accountIdToSteamId", () => {
  it("maps 0 to the base id", () => {
    expect(accountIdToSteamId(0)).toBe("76561197960265728");
  });

  it("maps a known pair", () => {
    expect(accountIdToSteamId(1)).toBe("76561197960265729");
    expect(accountIdToSteamId(39734272)).toBe("76561198000000000");
  });
});

describe("getPersonaState", () => {
  it.each([
    [0, "Offline"],
    [1, "Online"],
    [2, "Busy"],
    [3, "Away"],
    [4, "Snooze"],
    [5, "Looking to trade"],
    [6, "Looking to play"],
  ])("maps %i to %s", (state, label) => {
    expect(getPersonaState(state)).toBe(label);
  });

  it("returns Unknown for an unknown state", () => {
    expect(getPersonaState(7)).toBe("Unknown");
    expect(getPersonaState(-1)).toBe("Unknown");
  });
});

describe("withErrorHandling", () => {
  it("passes a resolved result through with its arguments", async () => {
    const wrapped = withErrorHandling(async (a: number, b: number) =>
      jsonResult({ sum: a + b })
    );
    expect(await wrapped(1, 2)).toEqual(jsonResult({ sum: 3 }));
  });

  it("converts a thrown error into a sanitized isError result", async () => {
    const wrapped = withErrorHandling(async () => {
      throw new AuthError();
    });
    expect(await wrapped()).toEqual({
      content: [
        { type: "text", text: "Authorization error: Check API key or profile privacy settings" },
      ],
      isError: true,
    });
  });
});

describe("jsonResult", () => {
  it("returns one pretty-printed text content block without isError", () => {
    const result = jsonResult({ a: 1, b: [2] });
    expect(result).toEqual({
      content: [{ type: "text", text: JSON.stringify({ a: 1, b: [2] }, null, 2) }],
    });
    expect(result.isError).toBeUndefined();
  });
});

describe("offsetSchema", () => {
  it("defaults to 0", () => {
    expect(offsetSchema.parse(undefined)).toBe(0);
  });

  it("accepts non-negative integers and rejects negatives and fractions", () => {
    expect(offsetSchema.safeParse(0).success).toBe(true);
    expect(offsetSchema.safeParse(25).success).toBe(true);
    expect(offsetSchema.safeParse(-1).success).toBe(false);
    expect(offsetSchema.safeParse(1.5).success).toBe(false);
  });
});

describe("limitSchema", () => {
  it("applies the given default", () => {
    expect(limitSchema(50).parse(undefined)).toBe(50);
  });

  it("enforces min 1 and the default max of 200", () => {
    const schema = limitSchema(50);
    expect(schema.safeParse(1).success).toBe(true);
    expect(schema.safeParse(200).success).toBe(true);
    expect(schema.safeParse(0).success).toBe(false);
    expect(schema.safeParse(201).success).toBe(false);
    expect(schema.safeParse(1.5).success).toBe(false);
  });

  it("honours a custom max", () => {
    const schema = limitSchema(10, 20);
    expect(schema.safeParse(20).success).toBe(true);
    expect(schema.safeParse(21).success).toBe(false);
  });
});

describe("parallelMap", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const delay = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

  it("never exceeds the concurrency limit and processes every item", async () => {
    vi.useFakeTimers();
    let active = 0;
    let peak = 0;
    const items = Array.from({ length: 100 }, (_, i) => i);
    const promise = parallelMap(
      items,
      async (n) => {
        active++;
        peak = Math.max(peak, active);
        await delay(5 + (n % 7) * 3);
        active--;
        return n;
      },
      10
    );
    await vi.runAllTimersAsync();
    const out = await promise;
    expect(peak).toBeLessThanOrEqual(10);
    expect(peak).toBeGreaterThan(1);
    expect(out).toHaveLength(100);
  });

  it("preserves input order regardless of completion order and drops null", async () => {
    vi.useFakeTimers();
    const promise = parallelMap(
      [1, 2, 3, 4, 5],
      async (n) => {
        await delay((6 - n) * 10);
        return n % 2 === 0 ? null : n * 10;
      },
      5
    );
    await vi.runAllTimersAsync();
    expect(await promise).toEqual([10, 30, 50]);
  });

  it("handles empty input", async () => {
    expect(await parallelMap([], async () => 1, 10)).toEqual([]);
  });

  it("rejects with the worker error without unhandled rejections", async () => {
    vi.useFakeTimers();
    const boom = new Error("boom");
    const promise = parallelMap(
      [1, 2, 3, 4, 5, 6],
      async (n) => {
        await delay(n * 10);
        if (n === 2) throw boom;
        return n;
      },
      3
    );
    const assertion = expect(promise).rejects.toBe(boom);
    await vi.runAllTimersAsync();
    await assertion;
  });

  it("rejects with the first error when several workers fail and stops starting items", async () => {
    vi.useFakeTimers();
    const first = new Error("first");
    const second = new Error("second");
    const fn = vi.fn(async (n: number) => {
      await delay(n * 10);
      if (n === 1) throw first;
      if (n === 2) throw second;
      return n;
    });
    const items = [1, 2, 3, 4, 5, 6, 7, 8];
    const promise = parallelMap(items, fn, 3);
    const assertion = expect(promise).rejects.toBe(first);
    await vi.runAllTimersAsync();
    await assertion;
    expect(fn.mock.calls.length).toBeLessThan(items.length);
  });
});
