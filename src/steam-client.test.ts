import { readFileSync } from "node:fs";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  SteamClient,
  TimeoutError,
  RateLimitError,
  AuthError,
  NotFoundError,
  UpstreamError,
  BadRequestError,
} from "./steam-client.js";
import { sanitizeErrorMessage } from "./helpers.js";

const fixture = (name: string) =>
  JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), "utf8"));

// Mock fetch globally
const mockFetch = vi.fn();
global.fetch = mockFetch;

describe("SteamClient", () => {
  let client: SteamClient;

  beforeEach(() => {
    client = new SteamClient({ apiKey: "test_api_key" });
    mockFetch.mockReset();
  });

  describe("getAppNames", () => {
    it("should batch fetch app names and return a map", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          response: {
            apps: [
              { appid: 440, name: "Team Fortress 2" },
              { appid: 730, name: "Counter-Strike 2" },
            ],
          },
        }),
      });

      const result = await client.getAppNames([440, 730]);

      expect(result.get(440)).toBe("Team Fortress 2");
      expect(result.get(730)).toBe("Counter-Strike 2");
      expect(result.size).toBe(2);
    });

    it("should return empty map and make no request for empty array", async () => {
      const result = await client.getAppNames([]);
      expect(result.size).toBe(0);
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it("should split large id lists into chunks of 100 and merge the names", async () => {
      const ids = Array.from({ length: 250 }, (_, i) => i + 1);
      mockFetch.mockImplementation(async (input: string) => {
        const url = new URL(input);
        const requested = [...url.searchParams.entries()]
          .filter(([key]) => /^appids\[\d+\]$/.test(key))
          .map(([, value]) => Number(value));
        return {
          ok: true,
          json: async () => ({
            response: {
              apps: requested.map((appid) => ({ appid, name: `App ${appid}` })),
            },
          }),
        };
      });

      const result = await client.getAppNames(ids);

      expect(mockFetch).toHaveBeenCalledTimes(3);
      const requests = mockFetch.mock.calls.map(([input]) => {
        const url = new URL(input as string);
        return [...url.searchParams.keys()].filter((key) => key.startsWith("appids["));
      });
      expect(requests.map((keys) => keys.length)).toEqual([100, 100, 50]);
      for (const keys of requests) {
        keys.forEach((key, i) => expect(key).toBe(`appids[${i}]`));
      }
      expect(result.size).toBe(250);
      expect(result.get(1)).toBe("App 1");
      expect(result.get(250)).toBe("App 250");
    });

    it("should request each unique id once when duplicates are given", async () => {
      mockFetch.mockImplementation(async (input: string) => {
        const url = new URL(input);
        const requested = [...url.searchParams.entries()]
          .filter(([key]) => key.startsWith("appids["))
          .map(([, value]) => Number(value));
        return {
          ok: true,
          json: async () => ({
            response: {
              apps: requested.map((appid) => ({ appid, name: `App ${appid}` })),
            },
          }),
        };
      });

      const ids = [440, 730, 440, 730, 570];
      const result = await client.getAppNames(ids);

      expect(mockFetch).toHaveBeenCalledTimes(1);
      const url = new URL(mockFetch.mock.calls[0][0] as string);
      expect(url.searchParams.getAll("appids[0]")).toEqual(["440"]);
      expect(url.searchParams.get("appids[1]")).toBe("730");
      expect(url.searchParams.get("appids[2]")).toBe("570");
      expect(url.searchParams.has("appids[3]")).toBe(false);
      expect(result.size).toBe(3);
    });
  });

  describe("getWishlist", () => {
    it("should return wishlist without names when includeNames is false", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          response: {
            items: [
              { appid: 123, priority: 1, date_added: 1700000000 },
              { appid: 456, priority: 2, date_added: 1700000001 },
            ],
          },
        }),
      });

      const result = await client.getWishlist("76561198000000000", false);

      expect(result).toHaveLength(2);
      expect(result[0].appid).toBe(123);
      expect(result[0].name).toBeUndefined();
    });

    it("should return wishlist with names when includeNames is true", async () => {
      // First call: getWishlist
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          response: {
            items: [
              { appid: 440, priority: 1, date_added: 1700000000 },
            ],
          },
        }),
      });

      // Second call: getAppNames
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          response: {
            apps: [{ appid: 440, name: "Team Fortress 2" }],
          },
        }),
      });

      const result = await client.getWishlist("76561198000000000", true);

      expect(result).toHaveLength(1);
      expect(result[0].appid).toBe(440);
      expect(result[0].name).toBe("Team Fortress 2");
    });
  });

  describe("name lookup failure", () => {
    const namesDown = () => ({ ok: false, status: 400 });

    it("getWishlist returns items without names when GetApps fails", async () => {
      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({ response: { items: [{ appid: 440, priority: 1, date_added: 1 }] } }),
        })
        .mockResolvedValueOnce(namesDown());
      const result = await client.getWishlist("76561198000000000", true);
      expect(result).toHaveLength(1);
      expect(result[0].name).toBeUndefined();
    });

    it("getBadges returns badges without names when GetApps fails", async () => {
      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({
            response: { badges: [{ badgeid: 1, level: 1, completion_time: 1, xp: 1, scarcity: 1, appid: 440 }] },
          }),
        })
        .mockResolvedValueOnce(namesDown());
      const result = await client.getBadges("76561198000000000", true);
      expect(result.badges).toHaveLength(1);
      expect(result.badges[0].game_name).toBeUndefined();
    });

    it("tryGetAppNames returns an empty map when GetApps fails", async () => {
      mockFetch.mockResolvedValueOnce(namesDown());
      expect((await client.tryGetAppNames([440])).size).toBe(0);
    });
  });

  describe("getFriendList", () => {
    it("should return friends without player info when includePlayerInfo is false", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          friendslist: {
            friends: [
              { steamid: "76561198000000001", relationship: "friend", friend_since: 1600000000 },
            ],
          },
        }),
      });

      const result = await client.getFriendList("76561198000000000", false);

      expect(result).toHaveLength(1);
      expect(result[0].steamid).toBe("76561198000000001");
      expect(result[0].personaname).toBeUndefined();
    });

    it("should return friends with player info when includePlayerInfo is true", async () => {
      // First call: getFriendList
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          friendslist: {
            friends: [
              { steamid: "76561198000000001", relationship: "friend", friend_since: 1600000000 },
            ],
          },
        }),
      });

      // Second call: getPlayerSummaries
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          response: {
            players: [
              {
                steamid: "76561198000000001",
                personaname: "TestPlayer",
                avatar: "https://example.com/avatar.jpg",
                personastate: 1,
              },
            ],
          },
        }),
      });

      const result = await client.getFriendList("76561198000000000", true);

      expect(result).toHaveLength(1);
      expect(result[0].steamid).toBe("76561198000000001");
      expect(result[0].personaname).toBe("TestPlayer");
      expect(result[0].personastate).toBe(1);
    });

    it("should batch player summaries in groups of 100", async () => {
      // Create 150 friends
      const friends = Array.from({ length: 150 }, (_, i) => ({
        steamid: `7656119800000000${i.toString().padStart(2, "0")}`,
        relationship: "friend",
        friend_since: 1600000000,
      }));

      // First call: getFriendList
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ friendslist: { friends } }),
      });

      // Second call: first batch of 100
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          response: {
            players: friends.slice(0, 100).map((f) => ({
              steamid: f.steamid,
              personaname: `Player${f.steamid}`,
            })),
          },
        }),
      });

      // Third call: second batch of 50
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          response: {
            players: friends.slice(100).map((f) => ({
              steamid: f.steamid,
              personaname: `Player${f.steamid}`,
            })),
          },
        }),
      });

      const result = await client.getFriendList("76561198000000000", true);

      expect(result).toHaveLength(150);
      // Verify all have names
      expect(result.every((f) => f.personaname)).toBe(true);
      // Should have made 3 fetch calls total
      expect(mockFetch).toHaveBeenCalledTimes(3);
    });
  });

  describe("getBadges", () => {
    it("should return badges without game names when includeGameNames is false", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          response: {
            badges: [
              { badgeid: 1, level: 1, completion_time: 1600000000, xp: 100, scarcity: 1000, appid: 440 },
            ],
            player_xp: 1000,
            player_level: 10,
            player_xp_needed_to_level_up: 100,
            player_xp_needed_current_level: 0,
          },
        }),
      });

      const result = await client.getBadges("76561198000000000", false);

      expect(result.badges).toHaveLength(1);
      expect(result.badges[0].appid).toBe(440);
      expect(result.badges[0].game_name).toBeUndefined();
    });

    it("should return badges with game names when includeGameNames is true", async () => {
      // First call: getBadges
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          response: {
            badges: [
              { badgeid: 1, level: 1, completion_time: 1600000000, xp: 100, scarcity: 1000, appid: 440 },
            ],
            player_xp: 1000,
            player_level: 10,
            player_xp_needed_to_level_up: 100,
            player_xp_needed_current_level: 0,
          },
        }),
      });

      // Second call: getAppNames
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          response: {
            apps: [{ appid: 440, name: "Team Fortress 2" }],
          },
        }),
      });

      const result = await client.getBadges("76561198000000000", true);

      expect(result.badges).toHaveLength(1);
      expect(result.badges[0].appid).toBe(440);
      expect(result.badges[0].game_name).toBe("Team Fortress 2");
    });

    it("should not fetch names for badges without appid", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          response: {
            badges: [
              { badgeid: 1, level: 1, completion_time: 1600000000, xp: 100, scarcity: 1000 }, // No appid
            ],
            player_xp: 1000,
            player_level: 10,
            player_xp_needed_to_level_up: 100,
            player_xp_needed_current_level: 0,
          },
        }),
      });

      const result = await client.getBadges("76561198000000000", true);

      expect(result.badges).toHaveLength(1);
      expect(result.badges[0].game_name).toBeUndefined();
      // Only 1 fetch call (no getAppNames needed)
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });
  });

  describe("request reliability (timeout + retry + typed errors)", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it("retries on a 500 then resolves the success payload", async () => {
      vi.useFakeTimers();
      mockFetch
        .mockResolvedValueOnce({ ok: false, status: 500, statusText: "Server Error" })
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({ response: { players: [{ steamid: "1", personaname: "X" }] } }),
        });

      const p = client.getPlayerSummaries(["76561198000000000"]);
      await vi.runAllTimersAsync();
      const players = await p;

      expect(players).toHaveLength(1);
      expect(mockFetch).toHaveBeenCalledTimes(2);
    });

    it("does NOT retry on a 404 and throws NotFoundError", async () => {
      mockFetch.mockResolvedValueOnce({ ok: false, status: 404, statusText: "Not Found" });

      await expect(client.getPlayerSummaries(["76561198000000000"])).rejects.toBeInstanceOf(
        NotFoundError
      );
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it("does NOT retry on an ok response (single attempt)", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ response: { players: [] } }),
      });

      await client.getPlayerSummaries(["76561198000000000"]);
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it("maps 401/403 to AuthError and 429 to RateLimitError", async () => {
      mockFetch.mockResolvedValueOnce({ ok: false, status: 401, statusText: "Unauthorized" });
      await expect(client.getPlayerSummaries(["76561198000000000"])).rejects.toBeInstanceOf(
        AuthError
      );

      // 429 is retriable: exhaust retries (3 attempts) then surface RateLimitError.
      vi.useFakeTimers();
      mockFetch.mockReset();
      mockFetch.mockResolvedValue({ ok: false, status: 429, statusText: "Too Many" });
      const p = client.getPlayerSummaries(["76561198000000000"]);
      p.catch(() => {});
      await vi.runAllTimersAsync();
      await expect(p).rejects.toBeInstanceOf(RateLimitError);
      expect(mockFetch).toHaveBeenCalledTimes(3);
    });

    it("throws UpstreamError when the body is not JSON", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => {
          throw new SyntaxError("Unexpected token < in JSON");
        },
      });

      await expect(client.getPlayerSummaries(["76561198000000000"])).rejects.toBeInstanceOf(
        UpstreamError
      );
    });

    it("aborts a hung request and surfaces TimeoutError", async () => {
      vi.useFakeTimers();
      mockFetch.mockImplementation(
        (_url: string, init: { signal: AbortSignal }) =>
          new Promise((_resolve, reject) => {
            init.signal.addEventListener("abort", () => {
              const err = new Error("aborted");
              err.name = "AbortError";
              reject(err);
            });
          })
      );

      const p = client.getPlayerSummaries(["76561198000000000"]);
      p.catch(() => {});
      await vi.runAllTimersAsync();
      await expect(p).rejects.toBeInstanceOf(TimeoutError);
    });
  });

  describe("getInventory", () => {
    it("maps a 403 to the 'Inventory is private' message", async () => {
      mockFetch.mockResolvedValueOnce({ ok: false, status: 403, statusText: "Forbidden" });

      await expect(client.getInventory("76561198000000000", 730)).rejects.toThrow(
        "Inventory is private"
      );
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it("threads start_assetid into the request URL as a cursor", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ assets: [], descriptions: [], total_inventory_count: 0, success: 1 }),
      });

      await client.getInventory("76561198000000000", 730, 2, 50, "12345");

      const calledUrl = mockFetch.mock.calls[0][0] as string;
      expect(calledUrl).toContain("start_assetid=12345");
    });
  });

  describe("searchStore", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it("returns only type='app' rows with numeric appids", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          total: 3,
          items: [
            { id: "440", name: "Team Fortress 2", type: "app", tiny_image: "x" },
            { id: 232250, name: "TF2 Bundle", type: "bundle" },
            { id: "570", name: "Dota 2", type: "app" },
          ],
        }),
      });

      const result = await client.searchStore("tf");

      expect(result.apps).toHaveLength(2);
      expect(result.apps[0]).toMatchObject({ appid: 440, name: "Team Fortress 2", type: "app" });
      expect(typeof result.apps[0].appid).toBe("number");
      expect(result.apps[1].appid).toBe(570);
      // store_total surfaces Steam's (capped) reported total.
      expect(result.store_total).toBe(3);
      // Bundle row must be filtered out so its package id never leaks as an appid.
      expect(result.apps.some((r) => r.name === "TF2 Bundle")).toBe(false);
    });

    it("does not append an API key and hits the storefront endpoint", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ total: 0, items: [] }),
      });

      await client.searchStore("nothing");

      const calledUrl = mockFetch.mock.calls[0][0] as string;
      expect(calledUrl).toContain("store.steampowered.com/api/storesearch/");
      expect(calledUrl).toContain("term=nothing");
      expect(calledUrl).not.toContain("key=");
    });

    it("retries once on a transient 500 then succeeds", async () => {
      vi.useFakeTimers();
      mockFetch
        .mockResolvedValueOnce({ ok: false, status: 500, statusText: "Server Error" })
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({ total: 1, items: [{ id: "1", name: "A", type: "app" }] }),
        });

      const p = client.searchStore("a");
      await vi.runAllTimersAsync();
      const result = await p;

      expect(result.apps).toHaveLength(1);
      expect(mockFetch).toHaveBeenCalledTimes(2);
    });
  });

  // === Endpoint coverage: URL, query params, unwrapping and fallbacks ===

  const STEAMID = "76561198000000000";

  function respondWith(body: unknown) {
    mockFetch.mockResolvedValueOnce({ ok: true, json: async () => body });
  }

  function lastUrl(): URL {
    return new URL(mockFetch.mock.calls.at(-1)![0] as string);
  }

  function expectApiCall(path: string): URL {
    const url = lastUrl();
    expect(url.origin).toBe("https://api.steampowered.com");
    expect(url.pathname).toBe(path);
    expect(url.searchParams.get("key")).toBe("test_api_key");
    expect(url.searchParams.get("format")).toBe("json");
    return url;
  }

  describe("resolveVanityUrl", () => {
    it("returns the steamid on success", async () => {
      respondWith({ response: { success: 1, steamid: STEAMID } });
      expect(await client.resolveVanityUrl("gaben")).toBe(STEAMID);
      expect(expectApiCall("/ISteamUser/ResolveVanityURL/v1/").searchParams.get("vanityurl")).toBe(
        "gaben"
      );
    });

    it("returns null when no match (success !== 1)", async () => {
      respondWith({ response: { success: 42, message: "No match" } });
      expect(await client.resolveVanityUrl("nobody")).toBeNull();
    });

    it("returns null when success is 1 but steamid is missing", async () => {
      respondWith({ response: { success: 1 } });
      expect(await client.resolveVanityUrl("odd")).toBeNull();
    });
  });

  describe("getOwnedGames", () => {
    it("sends steamid and the include flags and unwraps games", async () => {
      respondWith({ response: { game_count: 1, games: [{ appid: 440, playtime_forever: 5 }] } });
      const games = await client.getOwnedGames(STEAMID);
      expect(games).toEqual([{ appid: 440, playtime_forever: 5 }]);
      const url = expectApiCall("/IPlayerService/GetOwnedGames/v1/");
      expect(url.searchParams.get("steamid")).toBe(STEAMID);
      expect(url.searchParams.get("include_appinfo")).toBe("true");
      expect(url.searchParams.get("include_played_free_games")).toBe("true");
    });

    it("passes through false flags", async () => {
      respondWith({ response: { game_count: 0 } });
      await client.getOwnedGames(STEAMID, { includeAppInfo: false, includePlayedFreeGames: false });
      const url = lastUrl();
      expect(url.searchParams.get("include_appinfo")).toBe("false");
      expect(url.searchParams.get("include_played_free_games")).toBe("false");
    });

    it("sends no filter or unvetted params by default", async () => {
      respondWith({ response: { game_count: 0 } });
      await client.getOwnedGames(STEAMID);
      const url = lastUrl();
      expect(url.searchParams.has("appids_filter[0]")).toBe(false);
      expect(url.searchParams.has("skip_unvetted_apps")).toBe(false);
    });

    it("sends appids_filter[i] params for appIds", async () => {
      respondWith({ response: { game_count: 0 } });
      await client.getOwnedGames(STEAMID, { appIds: [440, 730, 570] });
      const url = lastUrl();
      expect(url.searchParams.get("appids_filter[0]")).toBe("440");
      expect(url.searchParams.get("appids_filter[1]")).toBe("730");
      expect(url.searchParams.get("appids_filter[2]")).toBe("570");
      expect(url.searchParams.has("appids_filter[3]")).toBe(false);
    });

    it("ignores an empty appIds list", async () => {
      respondWith({ response: { game_count: 0 } });
      await client.getOwnedGames(STEAMID, { appIds: [] });
      expect(lastUrl().searchParams.has("appids_filter[0]")).toBe(false);
    });

    it("sends skip_unvetted_apps=false when includeUnvettedApps is set", async () => {
      respondWith({ response: { game_count: 0 } });
      await client.getOwnedGames(STEAMID, { includeUnvettedApps: true });
      expect(lastUrl().searchParams.get("skip_unvetted_apps")).toBe("false");
    });

    it("returns [] when games is missing", async () => {
      respondWith({ response: {} });
      expect(await client.getOwnedGames(STEAMID)).toEqual([]);
    });
  });

  describe("getRecentlyPlayedGames", () => {
    it("sends count (default 10) and unwraps games", async () => {
      respondWith({ response: { total_count: 1, games: [{ appid: 440 }] } });
      expect(await client.getRecentlyPlayedGames(STEAMID)).toEqual([{ appid: 440 }]);
      const url = expectApiCall("/IPlayerService/GetRecentlyPlayedGames/v1/");
      expect(url.searchParams.get("steamid")).toBe(STEAMID);
      expect(url.searchParams.get("count")).toBe("10");
    });

    it("sends an explicit count and falls back to []", async () => {
      respondWith({ response: { total_count: 0 } });
      expect(await client.getRecentlyPlayedGames(STEAMID, 3)).toEqual([]);
      expect(lastUrl().searchParams.get("count")).toBe("3");
    });
  });

  describe("getSteamLevel", () => {
    it("returns player_level", async () => {
      respondWith({ response: { player_level: 27 } });
      expect(await client.getSteamLevel(STEAMID)).toBe(27);
      const url = expectApiCall("/IPlayerService/GetSteamLevel/v1/");
      expect(url.searchParams.get("steamid")).toBe(STEAMID);
    });
  });

  describe("getPlayerAchievements", () => {
    it("sends steamid/appid and unwraps playerstats", async () => {
      const stats = { steamID: STEAMID, gameName: "TF2", achievements: [], success: true };
      respondWith({ playerstats: stats });
      expect(await client.getPlayerAchievements(STEAMID, 440)).toEqual(stats);
      const url = expectApiCall("/ISteamUserStats/GetPlayerAchievements/v1/");
      expect(url.searchParams.get("steamid")).toBe(STEAMID);
      expect(url.searchParams.get("appid")).toBe("440");
      expect(url.searchParams.has("l")).toBe(false);
    });

    it("sends l when a language is given", async () => {
      respondWith({ playerstats: { achievements: [] } });
      await client.getPlayerAchievements(STEAMID, 440, "german");
      const url = expectApiCall("/ISteamUserStats/GetPlayerAchievements/v1/");
      expect(url.searchParams.get("l")).toBe("german");
    });
  });

  describe("getUserStatsForGame", () => {
    it("uses v2, sends steamid/appid and unwraps playerstats", async () => {
      const stats = { steamID: STEAMID, gameName: "TF2", stats: [{ name: "k", value: 1 }] };
      respondWith({ playerstats: stats });
      expect(await client.getUserStatsForGame(STEAMID, 440)).toEqual(stats);
      const url = expectApiCall("/ISteamUserStats/GetUserStatsForGame/v2/");
      expect(url.searchParams.get("steamid")).toBe(STEAMID);
      expect(url.searchParams.get("appid")).toBe("440");
    });
  });

  describe("getGlobalAchievementPercentages", () => {
    it("sends gameid and unwraps achievements", async () => {
      respondWith({ achievementpercentages: { achievements: [{ name: "A", percent: 12.5 }] } });
      expect(await client.getGlobalAchievementPercentages(440)).toEqual([
        { name: "A", percent: 12.5 },
      ]);
      const url = expectApiCall("/ISteamUserStats/GetGlobalAchievementPercentagesForApp/v2/");
      expect(url.searchParams.get("gameid")).toBe("440");
    });

    it("returns [] when the payload is missing", async () => {
      respondWith({});
      expect(await client.getGlobalAchievementPercentages(440)).toEqual([]);
    });
  });

  describe("getAppDetails", () => {
    it("requests the store appdetails endpoint (no key) and returns data", async () => {
      respondWith({ "440": { success: true, data: { name: "Team Fortress 2" } } });
      expect(await client.getAppDetails(440)).toEqual({ name: "Team Fortress 2" });
      const url = lastUrl();
      expect(url.origin).toBe("https://store.steampowered.com");
      expect(url.pathname).toBe("/api/appdetails");
      expect(url.searchParams.get("appids")).toBe("440");
      expect(url.searchParams.has("key")).toBe(false);
    });

    it("sends cc (lower-case) and l when given", async () => {
      respondWith({ "440": { success: true, data: {} } });
      await client.getAppDetails(440, { countryCode: "GB", language: "german" });
      const url = lastUrl();
      expect(url.searchParams.get("cc")).toBe("gb");
      expect(url.searchParams.get("l")).toBe("german");
    });

    it("omits cc and l by default", async () => {
      respondWith({ "440": { success: true, data: {} } });
      await client.getAppDetails(440);
      expect(lastUrl().searchParams.has("cc")).toBe(false);
      expect(lastUrl().searchParams.has("l")).toBe(false);
    });

    it("returns null when success is false", async () => {
      respondWith({ "440": { success: false } });
      expect(await client.getAppDetails(440)).toBeNull();
    });

    it("returns null when the app id is absent", async () => {
      respondWith({});
      expect(await client.getAppDetails(440)).toBeNull();
    });
  });

  describe.each([
    ["getTF2Items", "IEconItems_440"],
    ["getCSGOItems", "IEconItems_730"],
    ["getDota2Items", "IEconItems_570"],
  ] as const)("%s", (method, iface) => {
    it("calls GetPlayerItems and unwraps result.items", async () => {
      respondWith({ result: { status: 1, items: [{ id: "1", defindex: 5 }] } });
      expect(await client[method](STEAMID)).toEqual([{ id: "1", defindex: 5 }]);
      const url = expectApiCall(`/${iface}/GetPlayerItems/v1/`);
      expect(url.searchParams.get("steamid")).toBe(STEAMID);
    });

    it("returns [] when items are missing", async () => {
      respondWith({ result: { status: 15 } });
      expect(await client[method](STEAMID)).toEqual([]);
    });

    it("returns [] when result is missing", async () => {
      respondWith({});
      expect(await client[method](STEAMID)).toEqual([]);
    });
  });

  describe("getPlayerBans", () => {
    it("joins steamids with commas and unwraps players", async () => {
      respondWith({ players: [{ SteamId: STEAMID, VACBanned: false }] });
      const bans = await client.getPlayerBans([STEAMID, "76561198000000001"]);
      expect(bans).toHaveLength(1);
      const url = expectApiCall("/ISteamUser/GetPlayerBans/v1/");
      expect(url.searchParams.get("steamids")).toBe(`${STEAMID},76561198000000001`);
    });

    it("returns [] when players is missing", async () => {
      respondWith({});
      expect(await client.getPlayerBans([STEAMID])).toEqual([]);
    });
  });

  describe("getNewsForApp", () => {
    it("sends appid/count/maxlength defaults and unwraps newsitems", async () => {
      respondWith({ appnews: { appid: 440, newsitems: [{ gid: "1", title: "T" }] } });
      expect(await client.getNewsForApp(440)).toEqual([{ gid: "1", title: "T" }]);
      const url = expectApiCall("/ISteamNews/GetNewsForApp/v2/");
      expect(url.searchParams.get("appid")).toBe("440");
      expect(url.searchParams.get("count")).toBe("10");
      expect(url.searchParams.get("maxlength")).toBe("500");
    });

    it("sends explicit count/maxlength and falls back to []", async () => {
      respondWith({});
      expect(await client.getNewsForApp(440, 2, 100)).toEqual([]);
      const url = lastUrl();
      expect(url.searchParams.get("count")).toBe("2");
      expect(url.searchParams.get("maxlength")).toBe("100");
    });
  });

  describe("getNumberOfCurrentPlayers", () => {
    it("returns player_count", async () => {
      respondWith({ response: { player_count: 12345, result: 1 } });
      expect(await client.getNumberOfCurrentPlayers(440)).toBe(12345);
      const url = expectApiCall("/ISteamUserStats/GetNumberOfCurrentPlayers/v1/");
      expect(url.searchParams.get("appid")).toBe("440");
    });
  });

  describe("getSchemaForGame", () => {
    it("uses v2 and unwraps game", async () => {
      const game = { gameName: "TF2", gameVersion: "1", availableGameStats: {} };
      respondWith({ game });
      expect(await client.getSchemaForGame(440)).toEqual(game);
      const url = expectApiCall("/ISteamUserStats/GetSchemaForGame/v2/");
      expect(url.searchParams.get("appid")).toBe("440");
      expect(url.searchParams.has("l")).toBe(false);
    });

    it("sends l when a language is given", async () => {
      respondWith({ game: {} });
      await client.getSchemaForGame(440, "french");
      const url = expectApiCall("/ISteamUserStats/GetSchemaForGame/v2/");
      expect(url.searchParams.get("l")).toBe("french");
    });

    it("returns null when game is missing", async () => {
      respondWith({});
      expect(await client.getSchemaForGame(440)).toBeNull();
    });
  });

  describe("getUserGroupList", () => {
    it("unwraps groups", async () => {
      respondWith({ response: { success: true, groups: [{ gid: "1" }] } });
      expect(await client.getUserGroupList(STEAMID)).toEqual([{ gid: "1" }]);
      const url = expectApiCall("/ISteamUser/GetUserGroupList/v1/");
      expect(url.searchParams.get("steamid")).toBe(STEAMID);
    });

    it("returns [] when groups are missing", async () => {
      respondWith({ response: { success: true } });
      expect(await client.getUserGroupList(STEAMID)).toEqual([]);
    });
  });

  describe("getCommunityBadgeProgress", () => {
    it("omits badgeid when not given", async () => {
      respondWith({ response: { quests: [{ questid: 1, completed: true }] } });
      expect(await client.getCommunityBadgeProgress(STEAMID)).toEqual([
        { questid: 1, completed: true },
      ]);
      const url = expectApiCall("/IPlayerService/GetCommunityBadgeProgress/v1/");
      expect(url.searchParams.get("steamid")).toBe(STEAMID);
      expect(url.searchParams.has("badgeid")).toBe(false);
    });

    it("sends badgeid when given (including 0)", async () => {
      respondWith({ response: {} });
      expect(await client.getCommunityBadgeProgress(STEAMID, 2)).toEqual([]);
      expect(lastUrl().searchParams.get("badgeid")).toBe("2");

      respondWith({ response: {} });
      await client.getCommunityBadgeProgress(STEAMID, 0);
      expect(lastUrl().searchParams.get("badgeid")).toBe("0");
    });
  });

  describe("isPlayingSharedGame", () => {
    it("returns the response when a lender is present", async () => {
      respondWith({ response: { lender_steamid: "76561198000000009" } });
      expect(await client.isPlayingSharedGame(STEAMID, 440)).toEqual({
        lender_steamid: "76561198000000009",
      });
      const url = expectApiCall("/IPlayerService/IsPlayingSharedGame/v1/");
      expect(url.searchParams.get("steamid")).toBe(STEAMID);
      expect(url.searchParams.get("appid_playing")).toBe("440");
    });

    it("returns null when the lender is absent", async () => {
      respondWith({ response: {} });
      expect(await client.isPlayingSharedGame(STEAMID, 440)).toBeNull();
    });

    it("returns null when lender_steamid is an empty string", async () => {
      respondWith({ response: { lender_steamid: "" } });
      expect(await client.isPlayingSharedGame(STEAMID, 440)).toBeNull();
    });
  });

  describe("getGlobalStatsForGame", () => {
    it("sends indexed name[i] params, count and no dates by default", async () => {
      respondWith({ response: { globalstats: { a: { total: "10" }, b: { total: "20" } } } });
      const stats = await client.getGlobalStatsForGame(440, ["a", "b"]);
      expect(stats).toEqual([
        { name: "a", total: "10" },
        { name: "b", total: "20" },
      ]);
      const url = expectApiCall("/ISteamUserStats/GetGlobalStatsForGame/v1/");
      expect(url.searchParams.get("appid")).toBe("440");
      expect(url.searchParams.get("count")).toBe("2");
      expect(url.searchParams.get("name[0]")).toBe("a");
      expect(url.searchParams.get("name[1]")).toBe("b");
      expect(url.searchParams.has("startdate")).toBe(false);
      expect(url.searchParams.has("enddate")).toBe(false);
    });

    it("sends startdate and enddate when given", async () => {
      respondWith({ response: { globalstats: {} } });
      await client.getGlobalStatsForGame(440, ["a"], 1700000000, 1700086400);
      const url = lastUrl();
      expect(url.searchParams.get("startdate")).toBe("1700000000");
      expect(url.searchParams.get("enddate")).toBe("1700086400");
    });

    it("returns [] when globalstats is missing", async () => {
      respondWith({ response: {} });
      expect(await client.getGlobalStatsForGame(440, ["a"])).toEqual([]);
    });
  });

  describe("getServersAtAddress", () => {
    it("sends addr and unwraps servers", async () => {
      respondWith({ response: { success: true, servers: [{ addr: "1.2.3.4:27015" }] } });
      expect(await client.getServersAtAddress("1.2.3.4")).toEqual([{ addr: "1.2.3.4:27015" }]);
      const url = expectApiCall("/ISteamApps/GetServersAtAddress/v1/");
      expect(url.searchParams.get("addr")).toBe("1.2.3.4");
    });

    it("returns [] when servers are missing", async () => {
      respondWith({ response: { success: true } });
      expect(await client.getServersAtAddress("1.2.3.4")).toEqual([]);
    });
  });

  describe("upToDateCheck", () => {
    it("sends appid/version and returns the response", async () => {
      respondWith({ response: { up_to_date: false, version_is_listable: true, required_version: 9 } });
      expect(await client.upToDateCheck(440, 5)).toEqual({
        up_to_date: false,
        version_is_listable: true,
        required_version: 9,
      });
      const url = expectApiCall("/ISteamApps/UpToDateCheck/v1/");
      expect(url.searchParams.get("appid")).toBe("440");
      expect(url.searchParams.get("version")).toBe("5");
    });
  });

  describe("getWishlistItemCount", () => {
    it("returns the count", async () => {
      respondWith({ response: { count: 999 } });
      expect(await client.getWishlistItemCount(440)).toBe(999);
      const url = expectApiCall("/IWishlistService/GetWishlistItemCount/v1/");
      expect(url.searchParams.get("appid")).toBe("440");
    });

    it("falls back to 0 when count is missing", async () => {
      respondWith({});
      expect(await client.getWishlistItemCount(440)).toBe(0);
    });
  });

  describe("getTradeOffers", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it("sends flag defaults and a time_historical_cutoff of now", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2024-01-01T00:00:00Z"));
      respondWith({ response: { trade_offers_sent: [] } });
      expect(await client.getTradeOffers()).toEqual({ trade_offers_sent: [] });
      const url = expectApiCall("/IEconService/GetTradeOffers/v1/");
      expect(url.searchParams.get("get_sent_offers")).toBe("true");
      expect(url.searchParams.get("get_received_offers")).toBe("true");
      expect(url.searchParams.get("active_only")).toBe("true");
      expect(url.searchParams.get("get_descriptions")).toBe("false");
      expect(url.searchParams.get("time_historical_cutoff")).toBe("1704067200");
    });

    it("passes through explicit flags", async () => {
      respondWith({ response: {} });
      await client.getTradeOffers(false, true, false);
      const url = lastUrl();
      expect(url.searchParams.get("get_sent_offers")).toBe("false");
      expect(url.searchParams.get("get_received_offers")).toBe("true");
      expect(url.searchParams.get("active_only")).toBe("false");
    });

    it("falls back to {} when response is missing", async () => {
      respondWith({});
      expect(await client.getTradeOffers()).toEqual({});
    });
  });

  describe("getTradeOffersSummary", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it("sends time_last_visit 24h ago and returns the response", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2024-01-02T00:00:00Z"));
      const summary = { pending_received_count: 3 };
      respondWith({ response: summary });
      expect(await client.getTradeOffersSummary()).toEqual(summary);
      const url = expectApiCall("/IEconService/GetTradeOffersSummary/v1/");
      expect(url.searchParams.get("time_last_visit")).toBe(String(1704153600 - 86400));
    });

    it("falls back to an all-zero summary when response is missing", async () => {
      respondWith({});
      expect(await client.getTradeOffersSummary()).toEqual({
        pending_received_count: 0,
        new_received_count: 0,
        updated_received_count: 0,
        historical_received_count: 0,
        pending_sent_count: 0,
        newly_accepted_sent_count: 0,
        historical_sent_count: 0,
        escrow_received_count: 0,
        escrow_sent_count: 0,
      });
    });
  });

  describe("getTradeHistory", () => {
    it("sends defaults and returns the response", async () => {
      const history = { trades: [{ tradeid: "1" }], more: true, total_trades: 50 };
      respondWith({ response: history });
      expect(await client.getTradeHistory()).toEqual(history);
      const url = expectApiCall("/IEconService/GetTradeHistory/v1/");
      expect(url.searchParams.get("max_trades")).toBe("30");
      expect(url.searchParams.get("get_descriptions")).toBe("false");
      expect(url.searchParams.get("include_failed")).toBe("false");
      expect(url.searchParams.get("include_total")).toBe("true");
    });

    it("passes through explicit args", async () => {
      respondWith({ response: { trades: [], more: false } });
      await client.getTradeHistory(5, true, false);
      const url = lastUrl();
      expect(url.searchParams.get("max_trades")).toBe("5");
      expect(url.searchParams.get("include_failed")).toBe("true");
      expect(url.searchParams.get("include_total")).toBe("false");
    });

    it("falls back to an empty history when response is missing", async () => {
      respondWith({});
      expect(await client.getTradeHistory()).toEqual({ trades: [], more: false });
    });
  });

  describe("getTradeOffer", () => {
    it("returns the offer when found", async () => {
      respondWith({ response: { offer: { tradeofferid: "99" } } });
      expect(await client.getTradeOffer("99")).toEqual({
        offer: { tradeofferid: "99" },
        descriptions: [],
      });
      const url = expectApiCall("/IEconService/GetTradeOffer/v1/");
      expect(url.searchParams.get("tradeofferid")).toBe("99");
      expect(url.searchParams.get("get_descriptions")).toBe("true");
    });

    it("returns descriptions alongside the offer", async () => {
      const descriptions = [{ appid: 730, classid: "1", instanceid: "0", name: "Case" }];
      respondWith({ response: { offer: { tradeofferid: "99" }, descriptions } });
      expect(await client.getTradeOffer("99")).toEqual({
        offer: { tradeofferid: "99" },
        descriptions,
      });
    });

    it("returns null when no offer is present", async () => {
      respondWith({ response: {} });
      expect(await client.getTradeOffer("99")).toBeNull();
    });
  });

  describe("task 8 client correctness", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it("maps HTTP 400 to BadRequestError without retrying", async () => {
      mockFetch.mockResolvedValueOnce({ ok: false, status: 400, statusText: "Bad Request" });
      await expect(client.getPlayerSummaries([STEAMID])).rejects.toBeInstanceOf(BadRequestError);
      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(new BadRequestError().message).toBe("Steam rejected the request");
      expect(new BadRequestError().name).toBe("BadRequestError");
    });

    it("batches getPlayerSummaries in chunks of 100 and concatenates", async () => {
      const ids = Array.from({ length: 250 }, (_, i) => String(76561198000000000n + BigInt(i)));
      mockFetch.mockImplementation(async (url: string) => {
        const requested = new URL(url).searchParams.get("steamids")!.split(",");
        return {
          ok: true,
          json: async () => ({
            response: { players: requested.map((steamid) => ({ steamid })) },
          }),
        };
      });
      const players = await client.getPlayerSummaries(ids);
      expect(mockFetch).toHaveBeenCalledTimes(3);
      const sizes = mockFetch.mock.calls.map(
        (c) => new URL(c[0] as string).searchParams.get("steamids")!.split(",").length
      );
      expect(sizes).toEqual([100, 100, 50]);
      expect(players.map((p) => p.steamid)).toEqual(ids);
    });

    it("makes no request for an empty id list", async () => {
      expect(await client.getPlayerSummaries([])).toEqual([]);
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it("rejects a non-numeric start_assetid", async () => {
      await expect(
        client.getInventory(STEAMID, 730, 2, 50, "1&count=9999")
      ).rejects.toThrow("Invalid start_assetid");
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it("builds the inventory URL path and query params", async () => {
      respondWith({ assets: [], descriptions: [], total_inventory_count: 0, success: 1 });
      await client.getInventory(STEAMID, 730, 2, 50, "12345");
      const url = new URL(mockFetch.mock.calls[0][0] as string);
      expect(url.pathname).toBe(`/inventory/${STEAMID}/730/2`);
      expect(url.searchParams.get("l")).toBe("english");
      expect(url.searchParams.get("count")).toBe("50");
      expect(url.searchParams.get("start_assetid")).toBe("12345");
    });

    it("follows trade offer cursors and concatenates pages", async () => {
      respondWith({ response: { trade_offers_sent: [{ tradeofferid: "1" }], next_cursor: 5 } });
      respondWith({
        response: {
          trade_offers_sent: [{ tradeofferid: "2" }],
          trade_offers_received: [{ tradeofferid: "3" }],
          next_cursor: 0,
        },
      });
      const result = await client.getTradeOffers();
      expect(mockFetch).toHaveBeenCalledTimes(2);
      expect(new URL(mockFetch.mock.calls[0][0] as string).searchParams.has("cursor")).toBe(false);
      expect(new URL(mockFetch.mock.calls[1][0] as string).searchParams.get("cursor")).toBe("5");
      expect(result.trade_offers_sent?.map((o) => o.tradeofferid)).toEqual(["1", "2"]);
      expect(result.trade_offers_received?.map((o) => o.tradeofferid)).toEqual(["3"]);
    });

    it("stops following trade offer cursors after 10 pages", async () => {
      mockFetch.mockImplementation(async () => ({
        ok: true,
        json: async () => ({ response: { trade_offers_sent: [{ tradeofferid: "x" }], next_cursor: 9 } }),
      }));
      const result = await client.getTradeOffers();
      expect(mockFetch).toHaveBeenCalledTimes(10);
      expect(result.trade_offers_sent).toHaveLength(10);
      expect(result.truncated).toBe(true);
    });

    it("does not flag truncation when paging ends naturally", async () => {
      respondWith({ response: { trade_offers_sent: [], next_cursor: 0 } });
      expect((await client.getTradeOffers()).truncated).toBeUndefined();
    });

    it("sends the same time_historical_cutoff on every page", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2024-01-01T00:00:00Z"));
      mockFetch
        .mockImplementationOnce(async () => {
          vi.setSystemTime(new Date("2024-01-01T00:00:30Z"));
          return { ok: true, json: async () => ({ response: { next_cursor: 3 } }) };
        })
        .mockResolvedValueOnce({ ok: true, json: async () => ({ response: {} }) });
      await client.getTradeOffers();
      const cutoffs = mockFetch.mock.calls.map((c) =>
        new URL(c[0] as string).searchParams.get("time_historical_cutoff")
      );
      expect(cutoffs).toEqual(["1704067200", "1704067200"]);
    });
  });

  describe("retry branches (fake timers)", () => {
    const okBody = { response: { player_level: 5 } };

    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    function tooMany(retryAfter: string) {
      return {
        ok: false,
        status: 429,
        headers: { get: (name: string) => (name === "retry-after" ? retryAfter : null) },
      };
    }

    it("waits Retry-After seconds on a 429 before retrying", async () => {
      mockFetch
        .mockResolvedValueOnce(tooMany("2"))
        .mockResolvedValueOnce({ ok: true, json: async () => okBody });

      const p = client.getSteamLevel(STEAMID);
      await vi.advanceTimersByTimeAsync(1999);
      expect(mockFetch).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(mockFetch).toHaveBeenCalledTimes(2);
      expect(await p).toBe(5);
    });

    it("caps Retry-After at 5000 ms", async () => {
      mockFetch
        .mockResolvedValueOnce(tooMany("60"))
        .mockResolvedValueOnce({ ok: true, json: async () => okBody });

      const p = client.getSteamLevel(STEAMID);
      await vi.advanceTimersByTimeAsync(4999);
      expect(mockFetch).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(mockFetch).toHaveBeenCalledTimes(2);
      expect(await p).toBe(5);
    });

    it("retries a thrown network TypeError then succeeds", async () => {
      mockFetch
        .mockRejectedValueOnce(new TypeError("fetch failed"))
        .mockResolvedValueOnce({ ok: true, json: async () => okBody });

      const p = client.getSteamLevel(STEAMID);
      await vi.advanceTimersByTimeAsync(3000);
      expect(await p).toBe(5);
      expect(mockFetch).toHaveBeenCalledTimes(2);
    });

    it("throws a status-less UpstreamError after three network TypeErrors", async () => {
      mockFetch.mockRejectedValue(new TypeError("fetch failed"));

      const p = client.getSteamLevel(STEAMID);
      const settled = p.then(
        () => null,
        (e: unknown) => e
      );
      await vi.advanceTimersByTimeAsync(3000);
      const err = await settled;
      expect(err).toBeInstanceOf(UpstreamError);
      expect((err as UpstreamError).status).toBeUndefined();
      expect(sanitizeErrorMessage(err)).toBe("Steam API temporarily unavailable. Please try again later");
      expect(mockFetch).toHaveBeenCalledTimes(3);
    });

    it("throws UpstreamError(503) after three consecutive 503s", async () => {
      mockFetch.mockResolvedValue({ ok: false, status: 503 });

      const p = client.getSteamLevel(STEAMID);
      const settled = p.then(
        () => null,
        (e: unknown) => e
      );
      await vi.advanceTimersByTimeAsync(3000);
      const err = await settled;
      expect(err).toBeInstanceOf(UpstreamError);
      expect((err as UpstreamError).status).toBe(503);
      expect(mockFetch).toHaveBeenCalledTimes(3);
    });

    it("throws RateLimitError after three consecutive 429s", async () => {
      mockFetch.mockResolvedValue({ ok: false, status: 429 });

      const p = client.getSteamLevel(STEAMID);
      const settled = p.then(
        () => null,
        (e: unknown) => e
      );
      await vi.advanceTimersByTimeAsync(3000);
      expect(await settled).toBeInstanceOf(RateLimitError);
      expect(mockFetch).toHaveBeenCalledTimes(3);
    });
  });
  describe("store and charts", () => {
    const ok = (body: unknown) => ({ ok: true, json: async () => body });
    const calledUrl = (i = 0) => new URL(String(mockFetch.mock.calls[i][0]));

    it("getStoreItems sends input_json and returns store_items", async () => {
      mockFetch.mockResolvedValueOnce(ok(fixture("store-browse-get-items")));
      const items = await client.getStoreItems([1245620, 440, 1], "us", "english");
      const url = calledUrl();
      expect(url.pathname).toBe("/IStoreBrowseService/GetItems/v1/");
      expect(JSON.parse(url.searchParams.get("input_json")!)).toEqual({
        ids: [{ appid: 1245620 }, { appid: 440 }, { appid: 1 }],
        context: { country_code: "US", language: "english" },
        data_request: {
          include_basic_info: true,
          include_release: true,
          include_reviews: true,
          include_tag_count: 10,
          include_platforms: true,
        },
      });
      expect(items.map((i) => i.id)).toEqual([1245620, 440, 1]);
    });

    it("getStoreItems returns [] when Steam sends no store_items", async () => {
      mockFetch.mockResolvedValueOnce(ok({ response: {} }));
      expect(await client.getStoreItems([1], "US", "english")).toEqual([]);
    });

    it("getTagNames maps ids to names and fetches once per language", async () => {
      mockFetch.mockResolvedValue(ok(fixture("store-get-tag-list")));
      const a = await client.getTagNames("english");
      const b = await client.getTagNames("english");
      expect(a.get(122)).toBe("RPG");
      expect(b).toBe(a);
      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(calledUrl().pathname).toBe("/IStoreService/GetTagList/v1/");
      expect(calledUrl().searchParams.get("language")).toBe("english");
      await client.getTagNames("german");
      expect(mockFetch).toHaveBeenCalledTimes(2);
    });

    it("getTagNames does not cache a failed fetch", async () => {
      mockFetch.mockResolvedValueOnce({ ok: false, status: 400 });
      await expect(client.getTagNames("english")).rejects.toBeInstanceOf(BadRequestError);
      mockFetch.mockResolvedValueOnce(ok(fixture("store-get-tag-list")));
      expect((await client.getTagNames("english")).get(19)).toBe("Action");
    });

    it("getMostPlayedGames returns rollup_date and ranks", async () => {
      mockFetch.mockResolvedValueOnce(ok(fixture("charts-most-played")));
      const r = await client.getMostPlayedGames();
      expect(calledUrl().pathname).toBe("/ISteamChartsService/GetMostPlayedGames/v1/");
      expect(r.rollup_date).toBe(1797033600);
      expect(r.ranks[0]).toMatchObject({ rank: 1, appid: 730 });
    });

    it("getGamesByConcurrentPlayers returns last_update and ranks", async () => {
      mockFetch.mockResolvedValueOnce(ok(fixture("charts-concurrent")));
      const r = await client.getGamesByConcurrentPlayers();
      expect(calledUrl().pathname).toBe("/ISteamChartsService/GetGamesByConcurrentPlayers/v1/");
      expect(r.last_update).toBe(1797207099);
      expect(r.ranks[0].concurrent_in_game).toBe(569290);
    });

    it("getWeeklyTopSellers sends input_json with page_count", async () => {
      mockFetch.mockResolvedValueOnce(ok(fixture("store-weekly-top-sellers")));
      const r = await client.getWeeklyTopSellers("us", "english", 7);
      const url = calledUrl();
      expect(url.pathname).toBe("/IStoreTopSellersService/GetWeeklyTopSellers/v1/");
      expect(JSON.parse(url.searchParams.get("input_json")!)).toEqual({
        context: { country_code: "US", language: "english" },
        page_start: 0,
        page_count: 7,
        data_request: { include_basic_info: true },
      });
      expect(r.start_date).toBe(1796083200);
      expect(r.ranks[0].appid).toBe(2272360);
    });

    it("getFeaturedCategories uses the store endpoint with a lower-case cc", async () => {
      mockFetch.mockResolvedValueOnce(ok(fixture("store-featured-categories")));
      const r = await client.getFeaturedCategories("US", "english");
      const url = calledUrl();
      expect(url.origin + url.pathname).toBe("https://store.steampowered.com/api/featuredcategories");
      expect(url.searchParams.get("cc")).toBe("us");
      expect(url.searchParams.get("l")).toBe("english");
      expect(Object.keys(r)).toContain("specials");
    });

    it("queryWorkshopFiles sends query params and returns total and items", async () => {
      mockFetch.mockResolvedValueOnce(ok(fixture("workshop-query-files")));
      const r = await client.queryWorkshopFiles({
        appId: 440,
        searchText: "hat",
        queryType: 12,
        page: 2,
        perPage: 5,
      });
      const url = calledUrl();
      expect(url.pathname).toBe("/IPublishedFileService/QueryFiles/v1/");
      const p = url.searchParams;
      expect(p.get("appid")).toBe("440");
      expect(p.get("search_text")).toBe("hat");
      expect(p.get("query_type")).toBe("12");
      expect(p.get("page")).toBe("2");
      expect(p.get("numperpage")).toBe("5");
      expect(p.get("return_short_description")).toBe("true");
      expect(p.get("return_tags")).toBe("true");
      expect(p.get("return_vote_data")).toBe("true");
      expect(r.total).toBe(3183);
      expect(r.items[0].publishedfileid).toBe("642446800");
    });

    it("queryWorkshopFiles omits search_text and tolerates an empty response", async () => {
      mockFetch.mockResolvedValueOnce(ok({ response: {} }));
      const r = await client.queryWorkshopFiles({ appId: 440, queryType: 3, page: 1, perPage: 10 });
      expect(calledUrl().searchParams.has("search_text")).toBe(false);
      expect(r).toEqual({ total: 0, items: [] });
    });

    it("getWorkshopDetails sends indexed publishedfileids", async () => {
      mockFetch.mockResolvedValueOnce(ok(fixture("workshop-get-details")));
      const r = await client.getWorkshopDetails(["606778917", "1"]);
      const url = calledUrl();
      expect(url.pathname).toBe("/IPublishedFileService/GetDetails/v1/");
      expect(url.searchParams.get("publishedfileids[0]")).toBe("606778917");
      expect(url.searchParams.get("publishedfileids[1]")).toBe("1");
      expect(url.searchParams.get("short_description")).toBe("true");
      expect(url.searchParams.get("includetags")).toBe("true");
      expect(url.searchParams.get("includevotes")).toBe("true");
      expect(r).toHaveLength(2);
      expect(r[1].result).toBe(9);
    });

    it("getUserWorkshopFiles sends steamid, appid and paging", async () => {
      mockFetch.mockResolvedValueOnce(ok(fixture("workshop-get-user-files")));
      const r = await client.getUserWorkshopFiles("76561198104867238", { appId: 0, page: 1, perPage: 10 });
      const url = calledUrl();
      expect(url.pathname).toBe("/IPublishedFileService/GetUserFiles/v1/");
      expect(url.searchParams.get("steamid")).toBe("76561198104867238");
      expect(url.searchParams.get("appid")).toBe("0");
      expect(url.searchParams.get("page")).toBe("1");
      expect(url.searchParams.get("numperpage")).toBe("10");
      expect(url.searchParams.get("return_short_description")).toBe("true");
      expect(r.total).toBe(1);
      expect(r.items[0].publishedfileid).toBe("692085031");
    });

    it("getTradeHoldDurations sends steamid_target and optional token", async () => {
      mockFetch.mockResolvedValueOnce(ok({ response: { both_escrow: { escrow_end_duration_seconds: 5 } } }));
      const r = await client.getTradeHoldDurations("76561198000000001", "tok");
      const url = calledUrl();
      expect(url.pathname).toBe("/IEconService/GetTradeHoldDurations/v1/");
      expect(url.searchParams.get("steamid_target")).toBe("76561198000000001");
      expect(url.searchParams.get("trade_offer_access_token")).toBe("tok");
      expect(r.both_escrow?.escrow_end_duration_seconds).toBe(5);
      mockFetch.mockResolvedValueOnce(ok({}));
      expect(await client.getTradeHoldDurations("76561198000000001")).toEqual({});
      expect(calledUrl(1).searchParams.has("trade_offer_access_token")).toBe(false);
    });

    it("getTradeStatus sends tradeid and defaults empty arrays", async () => {
      mockFetch.mockResolvedValueOnce(ok({ response: {} }));
      const r = await client.getTradeStatus("42");
      const url = calledUrl();
      expect(url.pathname).toBe("/IEconService/GetTradeStatus/v1/");
      expect(url.searchParams.get("tradeid")).toBe("42");
      expect(url.searchParams.get("get_descriptions")).toBe("true");
      expect(r).toEqual({ trades: [], descriptions: [] });
    });

    it("getAssetClassInfo sends indexed classids and strips success", async () => {
      mockFetch.mockResolvedValueOnce(ok(fixture("economy-asset-class-info")));
      const r = await client.getAssetClassInfo(440, ["2675", "999999999"], "french");
      const url = calledUrl();
      expect(url.pathname).toBe("/ISteamEconomy/GetAssetClassInfo/v1/");
      expect(url.searchParams.get("appid")).toBe("440");
      expect(url.searchParams.get("class_count")).toBe("2");
      expect(url.searchParams.get("classid0")).toBe("2675");
      expect(url.searchParams.get("classid1")).toBe("999999999");
      expect(url.searchParams.get("language")).toBe("french");
      expect(r).not.toHaveProperty("success");
      expect(r).toHaveProperty("2675");
    });

    it("getMarketPriceOverview encodes the market hash name", async () => {
      mockFetch.mockResolvedValueOnce(ok(fixture("market-price-overview")));
      const r = await client.getMarketPriceOverview(730, "AK-47 | Redline (Field-Tested)", 3);
      const raw = String(mockFetch.mock.calls[0][0]);
      expect(raw).toContain("market_hash_name=AK-47%20%7C%20Redline%20(Field-Tested)");
      const url = calledUrl();
      expect(url.origin + url.pathname).toBe("https://steamcommunity.com/market/priceoverview/");
      expect(url.searchParams.get("appid")).toBe("730");
      expect(url.searchParams.get("currency")).toBe("3");
      expect(r.lowest_price).toBe("$28.08");
    });

    it("getMarketPriceOverview retries once on 429 then throws RateLimitError", async () => {
      vi.useFakeTimers();
      try {
        mockFetch.mockResolvedValue({ ok: false, status: 429, statusText: "Too Many" });
        const p = client.getMarketPriceOverview(730, "x", 1);
        p.catch(() => {});
        await vi.runAllTimersAsync();
        await expect(p).rejects.toBeInstanceOf(RateLimitError);
        expect(mockFetch).toHaveBeenCalledTimes(2);
      } finally {
        vi.useRealTimers();
      }
    });

    it("getCS2ServerStatus returns the result object", async () => {
      mockFetch.mockResolvedValueOnce(ok(fixture("cs2-game-servers-status")));
      const r = await client.getCS2ServerStatus();
      expect(calledUrl().pathname).toBe("/ICSGOServers_730/GetGameServersStatus/v1/");
      expect(r.app?.timestamp).toBe(1797207475);
    });
  });
});
