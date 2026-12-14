import { afterEach, describe, expect, it, vi } from "vitest";
import { connectTestClient } from "./test-helpers.js";
import { RateLimitError, TimeoutError, UpstreamError } from "./steam-client.js";

const TOOL_NAMES = [
  "get_player_summary", "get_friends_list", "get_steam_level", "resolve_vanity_url",
  "get_owned_games", "get_recently_played", "get_game_details", "get_achievements",
  "get_game_stats", "get_global_achievement_percentages", "get_perfect_games",
  "get_achievement_summary", "get_inventory", "get_tf2_inventory", "get_csgo_inventory",
  "get_dota2_inventory", "get_badges", "get_player_bans", "get_game_news", "get_player_count",
  "get_game_schema", "get_user_groups", "get_badge_progress", "is_playing_shared_game",
  "get_global_game_stats", "search_apps", "get_servers_at_address", "check_app_update",
  "get_wishlist", "get_wishlist_item_count", "get_trade_offers", "get_trade_offers_summary",
  "get_trade_history", "get_trade_offer",
];

const NEW_TOOL_NAMES = [
  "get_store_items", "get_top_games", "get_weekly_top_sellers", "get_featured_store_items",
  "search_workshop", "get_workshop_items", "get_user_workshop_files",
  "get_trade_hold_durations", "get_trade_status", "get_asset_class_info", "get_market_price",
  "get_cs2_server_status",
];

describe("createServer", () => {
  let close: (() => Promise<void>) | undefined;
  afterEach(async () => {
    await close?.();
    close = undefined;
  });

  it("registers the 34 original tools plus the store, chart, workshop, trade and market tools", async () => {
    const t = await connectTestClient({});
    close = t.close;
    const { tools } = await t.client.listTools();
    const names = tools.map((x) => x.name);
    expect(TOOL_NAMES).toHaveLength(34);
    for (const name of TOOL_NAMES) expect(names, name).toContain(name);
    for (const name of NEW_TOOL_NAMES) expect(names, name).toContain(name);
    expect(names).toHaveLength(46);
  });

  it("gives every tool a title and read-only, open-world annotations", async () => {
    const t = await connectTestClient({});
    close = t.close;
    const { tools } = await t.client.listTools();
    expect(tools).toHaveLength(TOOL_NAMES.length + NEW_TOOL_NAMES.length);
    for (const tool of tools) {
      expect(tool.title, tool.name).toBeTruthy();
      expect(tool.annotations?.readOnlyHint, tool.name).toBe(true);
      expect(tool.annotations?.openWorldHint, tool.name).toBe(true);
    }
    const titles = new Map(tools.map((x) => [x.name, x.title]));
    expect(titles.get("resolve_vanity_url")).toBe("Resolve Vanity URL");
    expect(titles.get("get_csgo_inventory")).toBe("Get CS2/CSGO Inventory");
    expect(titles.get("get_dota2_inventory")).toBe("Get Dota 2 Inventory");
  });

  it("uses the default steam id when none is given", async () => {
    const getSteamLevel = vi.fn(async () => 42);
    const t = await connectTestClient({ getSteamLevel });
    close = t.close;
    const res = await t.callTool("get_steam_level");
    expect(res.isError).toBe(false);
    expect(res.json).toEqual({ steam_level: 42 });
    expect(getSteamLevel).toHaveBeenCalledWith("76561197960287930");
  });

  it("errors when no steam id is available", async () => {
    const t = await connectTestClient({}, { defaultSteamId: undefined });
    close = t.close;
    const res = await t.callTool("get_steam_level");
    expect(res.isError).toBe(true);
    expect(res.text).toContain("No Steam ID provided and STEAM_ID environment variable not set");
  });
});

const ach = (flags: number[]) => ({
  steamID: "x",
  gameName: "G",
  success: true,
  achievements: flags.map((a, i) => ({ apiname: `a${i}`, achieved: a, unlocktime: 0 })),
});
const game = (appid: number, playtime: number, stats = true) => ({
  appid,
  name: `Game ${appid}`,
  playtime_forever: playtime,
  has_community_visible_stats: stats,
});

describe("get_perfect_games", () => {
  let close: (() => Promise<void>) | undefined;
  afterEach(async () => {
    await close?.();
    close = undefined;
  });

  it("detects perfect games and sorts by achievement count", async () => {
    const byApp: Record<number, ReturnType<typeof ach>> = {
      1: ach([1, 1]),
      2: ach([1, 0]),
      3: ach([1, 1, 1, 1, 1]),
    };
    const t = await connectTestClient({
      getOwnedGames: vi.fn(async () => [game(1, 60), game(2, 60), game(3, 120), game(4, 0), game(5, 60, false)]),
      getPlayerAchievements: vi.fn(async (_id: string, appid: number) => byApp[appid]),
    });
    close = t.close;
    const res = await t.callTool("get_perfect_games");
    expect(res.isError).toBe(false);
    const json = res.json as any;
    expect(json.perfect_game_count).toBe(2);
    expect(json.games.map((g: any) => g.appid)).toEqual([3, 1]);
    expect(json.games_eligible).toBe(3);
    expect(json.games_scanned).toBe(3);
    expect(json.scan_truncated).toBe(false);
    expect(json.failed_checks).toBe(0);
    expect(json.note).toBeUndefined();
  });

  it("does not request a language for achievement scans", async () => {
    const getPlayerAchievements = vi.fn(async () => ach([1]));
    const t = await connectTestClient({
      getOwnedGames: vi.fn(async () => [game(1, 10)]),
      getPlayerAchievements,
    });
    close = t.close;
    await t.callTool("get_perfect_games");
    expect(getPlayerAchievements.mock.calls[0]).toHaveLength(2);
  });

  it("scans the most-played games first and reports truncation", async () => {
    const getPlayerAchievements = vi.fn(async () => ach([1]));
    const t = await connectTestClient({
      getOwnedGames: vi.fn(async () => [game(1, 10), game(2, 300), game(3, 100)]),
      getPlayerAchievements,
    });
    close = t.close;
    const res = await t.callTool("get_perfect_games", { max_games: 2 });
    const json = res.json as any;
    expect(json.games_eligible).toBe(3);
    expect(json.games_scanned).toBe(2);
    expect(json.scan_truncated).toBe(true);
    const scanned = getPlayerAchievements.mock.calls.map((c) => (c as unknown[])[1]).sort();
    expect(scanned).toEqual([2, 3]);
  });

  it("counts transient failures but not plain errors", async () => {
    const t = await connectTestClient({
      getOwnedGames: vi.fn(async () => [game(1, 60), game(2, 60), game(3, 60), game(4, 60), game(5, 60)]),
      getPlayerAchievements: vi.fn(async (_id: string, appid: number) => {
        if (appid === 1) throw new RateLimitError();
        if (appid === 2) throw new Error("Requested app has no stats");
        if (appid === 3) throw new TimeoutError();
        if (appid === 4) throw new UpstreamError(404);
        return ach([1]);
      }),
    });
    close = t.close;
    const json = (await t.callTool("get_perfect_games")).json as any;
    expect(json.failed_checks).toBe(2);
    expect(json.perfect_game_count).toBe(1);
    expect(json.note).toBe(
      "Some games could not be checked (rate limiting or Steam errors); results may be incomplete. Try again later or lower max_games."
    );
  });

  it("counts a status-less UpstreamError from exhausted network retries", async () => {
    const t = await connectTestClient({
      getOwnedGames: vi.fn(async () => [game(1, 60)]),
      getPlayerAchievements: vi.fn(async () => {
        throw new UpstreamError(undefined, "Network error reaching Steam");
      }),
    });
    close = t.close;
    const json = (await t.callTool("get_perfect_games")).json as any;
    expect(json.failed_checks).toBe(1);
  });

  it("counts UpstreamError without status or with 5xx as failed", async () => {
    const t = await connectTestClient({
      getOwnedGames: vi.fn(async () => [game(1, 60), game(2, 60)]),
      getPlayerAchievements: vi.fn(async (_id: string, appid: number) => {
        throw new UpstreamError(appid === 1 ? undefined : 503);
      }),
    });
    close = t.close;
    const json = (await t.callTool("get_perfect_games")).json as any;
    expect(json.failed_checks).toBe(2);
  });
});

describe("get_achievements and get_game_schema language", () => {
  let close: (() => Promise<void>) | undefined;
  afterEach(async () => {
    await close?.();
    close = undefined;
  });

  it("passes language to get_achievements and get_game_schema", async () => {
    const getPlayerAchievements = vi.fn(async () => ach([1]));
    const getSchemaForGame = vi.fn(async () => ({ gameName: "G", gameVersion: "1" }));
    const t = await connectTestClient({ getPlayerAchievements, getSchemaForGame });
    close = t.close;
    const sid = "76561198000000000";
    await t.callTool("get_achievements", { steam_id: sid, app_id: 1 });
    await t.callTool("get_achievements", { steam_id: sid, app_id: 1, language: "german" });
    const noStats = await t.callTool("get_game_schema", { app_id: 1 });
    await t.callTool("get_game_schema", { app_id: 1, language: "french" });
    expect(noStats.isError).toBe(false);
    expect(noStats.json).toEqual({
      game_name: "G",
      game_version: "1",
      achievement_count: 0,
      stat_count: 0,
      achievements: [],
      stats: [],
    });
    expect(getPlayerAchievements.mock.calls.map((c) => (c as unknown[])[2])).toEqual(["english", "german"]);
    expect(getSchemaForGame.mock.calls.map((c) => (c as unknown[])[1])).toEqual(["english", "french"]);
    const bad = await t.callTool("get_achievements", { steam_id: sid, app_id: 1, language: "De-1" });
    expect(bad.isError).toBe(true);
  });
});

describe("get_achievement_summary", () => {
  let close: (() => Promise<void>) | undefined;
  afterEach(async () => {
    await close?.();
    close = undefined;
  });

  it("returns summaries in input order even when fakes resolve out of order", async () => {
    const t = await connectTestClient({
      getPlayerAchievements: vi.fn(async (_id: string, appid: number) => {
        await new Promise((r) => setTimeout(r, (4 - appid) * 10));
        return ach([1, 0]);
      }),
    });
    close = t.close;
    const res = await t.callTool("get_achievement_summary", { app_ids: [1, 2, 3] });
    const json = res.json as any;
    expect(json.summaries.map((s: any) => s.appid)).toEqual([1, 2, 3]);
    expect(json.summaries[0]).toMatchObject({ unlocked: 1, total: 2, percent: 50 });
    expect(json.failed_checks).toBe(0);
    expect(json.note).toBeUndefined();
  });

  it("does not request a language for achievement scans", async () => {
    const getPlayerAchievements = vi.fn(async () => ach([1]));
    const t = await connectTestClient({ getPlayerAchievements });
    close = t.close;
    await t.callTool("get_achievement_summary", { app_ids: [1] });
    expect(getPlayerAchievements.mock.calls[0]).toHaveLength(2);
  });

  it("counts failed checks and adds the note", async () => {
    const t = await connectTestClient({
      getPlayerAchievements: vi.fn(async (_id: string, appid: number) => {
        if (appid === 1) throw new RateLimitError();
        if (appid === 2) throw new Error("no stats");
        return ach([1]);
      }),
    });
    close = t.close;
    const json = (await t.callTool("get_achievement_summary", { app_ids: [1, 2, 3] })).json as any;
    expect(json.failed_checks).toBe(1);
    expect(json.game_count).toBe(1);
    expect(json.note).toBe(
      "Some games could not be checked (rate limiting or Steam errors); results may be incomplete. Try again later or pass fewer app_ids."
    );
  });
});

describe("get_owned_games", () => {
  let close: (() => Promise<void>) | undefined;
  afterEach(async () => {
    await close?.();
    close = undefined;
  });

  const many = (n: number) => Array.from({ length: n }, (_, i) => game(i + 1, i));

  it("pages 100 games by default and reports has_more", async () => {
    const getOwnedGames = vi.fn(async (_id: string, _opts?: unknown) => many(250));
    const t = await connectTestClient({ getOwnedGames });
    close = t.close;
    const json = (await t.callTool("get_owned_games")).json as any;
    expect(json.total_games).toBe(250);
    expect(json.returned).toBe(100);
    expect(json.has_more).toBe(true);
    expect(getOwnedGames.mock.calls[0]?.[1]).toMatchObject({ appIds: undefined, includeUnvettedApps: false });
  });

  it("passes app_ids and computes not_owned", async () => {
    const getOwnedGames = vi.fn(async (_id: string, _opts?: unknown) => [game(1, 5), game(3, 10)]);
    const t = await connectTestClient({ getOwnedGames });
    close = t.close;
    const json = (await t.callTool("get_owned_games", { app_ids: [1, 2, 3, 4] })).json as any;
    expect(json.not_owned).toEqual([2, 4]);
    expect(json.total_games).toBe(2);
    expect(getOwnedGames.mock.calls[0]?.[1]).toMatchObject({ appIds: [1, 2, 3, 4] });
  });

  it("omits not_owned without app_ids", async () => {
    const t = await connectTestClient({ getOwnedGames: vi.fn(async () => [game(1, 5)]) });
    close = t.close;
    const json = (await t.callTool("get_owned_games")).json as any;
    expect(json.not_owned).toBeUndefined();
  });

  it("forwards include_unvetted_apps and include_free_games", async () => {
    const getOwnedGames = vi.fn(async (_id: string, _opts?: unknown) => [] as ReturnType<typeof game>[]);
    const t = await connectTestClient({ getOwnedGames });
    close = t.close;
    await t.callTool("get_owned_games", { include_unvetted_apps: true, include_free_games: false });
    expect(getOwnedGames.mock.calls[0]?.[1]).toMatchObject({
      includeUnvettedApps: true,
      includePlayedFreeGames: false,
    });
  });

  it("sorts by playtime, name and recent", async () => {
    const games = [
      { ...game(1, 10), name: "Bravo", playtime_2weeks: 1 },
      { ...game(2, 30), name: "Alpha", playtime_2weeks: 0 },
      { ...game(3, 20), name: "Charlie", playtime_2weeks: 9 },
    ];
    const t = await connectTestClient({ getOwnedGames: vi.fn(async () => [...games]) });
    close = t.close;
    const ids = async (sort_by?: string) =>
      ((await t.callTool("get_owned_games", sort_by ? { sort_by } : {})).json as any).games.map((g: any) => g.appid);
    expect(await ids()).toEqual([2, 3, 1]);
    expect(await ids("name")).toEqual([2, 1, 3]);
    expect(await ids("recent")).toEqual([3, 1, 2]);
  });

  it("applies offset", async () => {
    const t = await connectTestClient({ getOwnedGames: vi.fn(async () => many(250)) });
    close = t.close;
    const json = (await t.callTool("get_owned_games", { offset: 200, limit: 100 })).json as any;
    expect(json.returned).toBe(50);
    expect(json.has_more).toBe(false);
  });
});

describe("get_inventory / get_trade_offer / get_trade_offers behaviour", () => {
  let close: (() => Promise<void>) | undefined;
  afterEach(async () => {
    await close?.();
    close = undefined;
  });

  it("rejects a non-numeric start_assetid for get_inventory", async () => {
    const getInventory = vi.fn();
    const t = await connectTestClient({ getInventory });
    close = t.close;
    const res = await t.callTool("get_inventory", {
      steam_id: "76561198000000000",
      app_id: 730,
      start_assetid: "abc",
    });
    expect(res.isError).toBe(true);
    expect(getInventory).not.toHaveBeenCalled();
  });

  it("keeps get_trade_offer output fields unchanged", async () => {
    const offer = {
      tradeofferid: "99",
      accountid_other: 1234,
      message: "hi",
      trade_offer_state: 2,
      items_to_give: [{ assetid: "1" }],
      items_to_receive: [],
      is_our_offer: true,
      time_created: 1700000000,
      time_updated: 1700000100,
      expiration_time: 1700000200,
    };
    const t = await connectTestClient({ getTradeOffer: async () => ({ offer, descriptions: [] }) });
    close = t.close;
    const res = await t.callTool("get_trade_offer", { trade_offer_id: "99" });
    expect(res.isError).toBe(false);
    expect(res.json).toEqual({
      offer_id: "99",
      partner_account_id: 1234,
      partner_steam_id: "76561197960266962",
      message: "hi",
      state: "Active",
      items_to_give: [{ assetid: "1" }],
      items_to_receive: [],
      is_our_offer: true,
      created: "2023-11-14T22:13:20.000Z",
      updated: "2023-11-14T22:15:00.000Z",
      expires: "2023-11-14T22:16:40.000Z",
    });
  });

  it("returns null get_trade_offer timestamps when Steam omits or zeroes them", async () => {
    const offer = {
      tradeofferid: "99",
      accountid_other: 1234,
      message: "",
      trade_offer_state: 2,
      is_our_offer: false,
      time_created: 0,
      time_updated: 0,
    };
    const t = await connectTestClient({ getTradeOffer: async () => ({ offer, descriptions: [] }) });
    close = t.close;
    const res = await t.callTool("get_trade_offer", { trade_offer_id: "99" });
    expect(res.json).toMatchObject({ created: null, updated: null, expires: null });
  });

  it("reports a missing trade offer", async () => {
    const t = await connectTestClient({ getTradeOffer: async () => null });
    close = t.close;
    const res = await t.callTool("get_trade_offer", { trade_offer_id: "99" });
    expect(res.text).toBe("Trade offer not found");
  });

  it("surfaces truncated trade-offer paging", async () => {
    const t = await connectTestClient({
      getTradeOffers: async () => ({ trade_offers_sent: [], truncated: true }),
    });
    close = t.close;
    const res = await t.callTool("get_trade_offers", { include_partner_names: false });
    expect(res.json.truncated).toBe(true);
    expect(res.json.note).toBe(
      "Steam has more trade offers than this server pages through (10 pages); counts may be incomplete."
    );
  });

  it("omits the note when trade-offer paging is complete", async () => {
    const t = await connectTestClient({ getTradeOffers: async () => ({}) });
    close = t.close;
    const res = await t.callTool("get_trade_offers", { include_partner_names: false });
    expect(res.json.truncated).toBe(false);
    expect(res.json.note).toBeUndefined();
  });
});

describe("task 9 tool parameter and output fixes", () => {
  let close: (() => Promise<void>) | undefined;
  afterEach(async () => {
    await close?.();
    close = undefined;
  });

  it.each([
    ["get_game_details", {}],
    ["get_game_stats", {}],
    ["get_global_achievement_percentages", {}],
    ["is_playing_shared_game", {}],
  ])("rejects non-integer and non-positive app_id for %s", async (tool, extra) => {
    const t = await connectTestClient({});
    close = t.close;
    expect((await t.callTool(tool, { ...extra, app_id: 1.5 })).isError).toBe(true);
    expect((await t.callTool(tool, { ...extra, app_id: 0 })).isError).toBe(true);
  });

  it("rejects fractional max_trades", async () => {
    const getTradeHistory = vi.fn();
    const t = await connectTestClient({ getTradeHistory });
    close = t.close;
    expect((await t.callTool("get_trade_history", { max_trades: 2.5 })).isError).toBe(true);
    expect(getTradeHistory).not.toHaveBeenCalled();
  });

  describe("get_inventory page size", () => {
    const inv = { assets: [], descriptions: [], total_inventory_count: 0 };
    const run = async (args: Record<string, unknown>) => {
      const getInventory = vi.fn(async (..._a: unknown[]) => inv);
      const t = await connectTestClient({ getInventory });
      close = t.close;
      await t.callTool("get_inventory", { steam_id: "76561198000000000", app_id: 730, ...args });
      return getInventory.mock.calls[0][3];
    };
    it("defaults to 50", async () => expect(await run({})).toBe(50));
    it("honours the deprecated count alias", async () => expect(await run({ count: 7 })).toBe(7));
    it("prefers limit over count", async () => expect(await run({ limit: 3, count: 7 })).toBe(3));
  });

  it("adds partner_steam_id and item names to get_trade_offer", async () => {
    const offer = {
      tradeofferid: "99",
      accountid_other: 1234,
      message: "",
      trade_offer_state: 2,
      items_to_give: [
        { assetid: "1", classid: "10", instanceid: "0" },
        { assetid: "2", classid: "20", instanceid: "5" },
        { assetid: "3", classid: "30", instanceid: "0" },
      ],
      items_to_receive: [{ assetid: "4", classid: "10", instanceid: "9" }],
      is_our_offer: false,
      time_created: 1700000000,
      time_updated: 1700000000,
      expiration_time: 1700000000,
    };
    const descriptions = [
      { appid: 730, classid: "10", instanceid: "0", name: "Case", market_hash_name: "Case MHN" },
      { appid: 730, classid: "20", instanceid: "0", name: "Knife", market_hash_name: "Knife MHN" },
    ];
    const t = await connectTestClient({ getTradeOffer: async () => ({ offer, descriptions }) });
    close = t.close;
    const { json } = await t.callTool("get_trade_offer", { trade_offer_id: "99" });
    expect(json.partner_account_id).toBe(1234);
    expect(json.partner_steam_id).toBe("76561197960266962");
    expect(json.items_to_give[0]).toMatchObject({ name: "Case", market_hash_name: "Case MHN" });
    // classid-only fallback
    expect(json.items_to_give[1]).toMatchObject({ name: "Knife", market_hash_name: "Knife MHN" });
    // no description: unchanged
    expect(json.items_to_give[2]).toEqual({ assetid: "3", classid: "30", instanceid: "0" });
    expect(json.items_to_receive[0]).toMatchObject({ name: "Case" });
  });

  describe("get_global_game_stats dates", () => {
    it("converts dates to unix seconds", async () => {
      const getGlobalStatsForGame = vi.fn(async () => []);
      const t = await connectTestClient({ getGlobalStatsForGame });
      close = t.close;
      const res = await t.callTool("get_global_game_stats", {
        app_id: 730,
        stat_names: ["a"],
        start_date: "2024-01-01",
        end_date: "2024-01-02",
      });
      expect(res.isError).toBe(false);
      expect(getGlobalStatsForGame).toHaveBeenCalledWith(730, ["a"], 1704067200, 1704153600);
    });
    it("omits dates when not given", async () => {
      const getGlobalStatsForGame = vi.fn(async () => []);
      const t = await connectTestClient({ getGlobalStatsForGame });
      close = t.close;
      await t.callTool("get_global_game_stats", { app_id: 730, stat_names: ["a"] });
      expect(getGlobalStatsForGame).toHaveBeenCalledWith(730, ["a"], undefined, undefined);
    });
    it("rejects a start_date later than end_date", async () => {
      const getGlobalStatsForGame = vi.fn(async () => []);
      const t = await connectTestClient({ getGlobalStatsForGame });
      close = t.close;
      const res = await t.callTool("get_global_game_stats", {
        app_id: 730,
        stat_names: ["a"],
        start_date: "2024-02-01",
        end_date: "2024-01-01",
      });
      expect(res.isError).toBe(true);
      expect(res.text).toBe("start_date must not be later than end_date");
      expect(getGlobalStatsForGame).not.toHaveBeenCalled();
    });
    it("rejects malformed dates", async () => {
      const t = await connectTestClient({ getGlobalStatsForGame: vi.fn() });
      close = t.close;
      const res = await t.callTool("get_global_game_stats", { app_id: 730, stat_names: ["a"], start_date: "yesterday" });
      expect(res.isError).toBe(true);
    });
  });

  describe("search_apps locale", () => {
    it("passes lower-cased cc and language", async () => {
      const searchStore = vi.fn(async () => ({ apps: [] }));
      const t = await connectTestClient({ searchStore });
      close = t.close;
      await t.callTool("search_apps", { query: "x", country_code: "GB", language: "french" });
      expect(searchStore).toHaveBeenCalledWith("x", "gb", "french");
    });
    it("defaults to us / english", async () => {
      const searchStore = vi.fn(async () => ({ apps: [] }));
      const t = await connectTestClient({ searchStore });
      close = t.close;
      await t.callTool("search_apps", { query: "x" });
      expect(searchStore).toHaveBeenCalledWith("x", "us", "english");
    });
    it("rejects an invalid country code", async () => {
      const t = await connectTestClient({ searchStore: vi.fn() });
      close = t.close;
      expect((await t.callTool("search_apps", { query: "x", country_code: "USA" })).isError).toBe(true);
    });
  });
});

describe("get_game_details summary and locale", () => {
  let close: (() => Promise<void>) | undefined;
  afterEach(async () => {
    await close?.();
    close = undefined;
  });

  const raw = {
    steam_appid: 440,
    name: "Team Fortress 2",
    type: "game",
    is_free: false,
    short_description: "Short.",
    detailed_description: "<p>Long</p>",
    about_the_game: "<p>About</p>",
    pc_requirements: { minimum: "<ul>x</ul>" },
    developers: ["Valve"],
    publishers: ["Valve"],
    release_date: { coming_soon: false, date: "10 Oct, 2007" },
    price_overview: {
      currency: "USD",
      initial: 2000,
      final: 1000,
      discount_percent: 50,
      initial_formatted: "$20.00",
      final_formatted: "$10.00",
    },
    platforms: { windows: true, mac: false, linux: true },
    genres: [{ id: "1", description: "Action" }],
    categories: [{ id: 1, description: "Multi-player" }, { id: 2, description: "Co-op" }],
    metacritic: { score: 92, url: "x" },
    recommendations: { total: 1234 },
    achievements: { total: 520 },
    dlc: [1, 2, 3],
    required_age: 0,
    website: null,
    header_image: "https://img/h.jpg",
  };

  it("returns a compact summary by default", async () => {
    const getAppDetails = vi.fn(async (..._a: unknown[]) => raw);
    const t = await connectTestClient({ getAppDetails });
    close = t.close;
    const res = await t.callTool("get_game_details", { app_id: 440 });
    expect(getAppDetails).toHaveBeenCalledWith(440, { countryCode: undefined, language: undefined });
    expect(res.json).toEqual({
      app_id: 440,
      name: "Team Fortress 2",
      type: "game",
      is_free: false,
      short_description: "Short.",
      developers: ["Valve"],
      publishers: ["Valve"],
      release_date: { coming_soon: false, date: "10 Oct, 2007" },
      price: {
        currency: "USD",
        initial_formatted: "$20.00",
        final_formatted: "$10.00",
        discount_percent: 50,
      },
      platforms: { windows: true, mac: false, linux: true },
      genres: ["Action"],
      categories: ["Multi-player", "Co-op"],
      metacritic_score: 92,
      recommendations: 1234,
      achievement_count: 520,
      dlc_count: 3,
      required_age: 0,
      website: null,
      header_image: "https://img/h.jpg",
      store_url: "https://store.steampowered.com/app/440",
    });
    const text = JSON.stringify(res.json);
    expect(text).not.toContain("detailed_description");
    expect(text).not.toContain("about_the_game");
    expect(text).not.toContain("pc_requirements");
  });

  it("uses null/0/[] for missing optional fields", async () => {
    const t = await connectTestClient({
      getAppDetails: vi.fn(async () => ({ steam_appid: 1, name: "Free", is_free: true })),
    });
    close = t.close;
    const json = (await t.callTool("get_game_details", { app_id: 1 })).json as any;
    expect(json.price).toBeNull();
    expect(json.metacritic_score).toBeNull();
    expect(json.recommendations).toBeNull();
    expect(json.achievement_count).toBeNull();
    expect(json.dlc_count).toBe(0);
    expect(json.genres).toEqual([]);
    expect(json.categories).toEqual([]);
  });

  it("always includes every summary key for a sparse payload", async () => {
    const t = await connectTestClient({
      getAppDetails: vi.fn(async () => ({ genres: [null, { description: "RPG" }], categories: [null] })),
    });
    close = t.close;
    const json = (await t.callTool("get_game_details", { app_id: 7 })).json as any;
    expect(json).toEqual({
      app_id: 7,
      name: null,
      type: null,
      is_free: null,
      short_description: null,
      developers: [],
      publishers: [],
      release_date: null,
      price: null,
      platforms: null,
      genres: ["RPG"],
      categories: [],
      metacritic_score: null,
      recommendations: null,
      achievement_count: null,
      dlc_count: 0,
      required_age: null,
      website: null,
      header_image: null,
      store_url: "https://store.steampowered.com/app/7",
    });
  });

  it("passes the raw payload through for detail_level full", async () => {
    const t = await connectTestClient({ getAppDetails: vi.fn(async () => raw) });
    close = t.close;
    const res = await t.callTool("get_game_details", { app_id: 440, detail_level: "full" });
    expect(res.json).toEqual(raw);
  });

  it("forwards country_code and language", async () => {
    const getAppDetails = vi.fn(async (..._a: unknown[]) => raw);
    const t = await connectTestClient({ getAppDetails });
    close = t.close;
    await t.callTool("get_game_details", { app_id: 440, country_code: "gb", language: "german" });
    expect(getAppDetails).toHaveBeenCalledWith(440, { countryCode: "gb", language: "german" });
  });

  it("rejects a bad country_code and detail_level", async () => {
    const t = await connectTestClient({});
    close = t.close;
    expect((await t.callTool("get_game_details", { app_id: 440, country_code: "USA" })).isError).toBe(true);
    expect((await t.callTool("get_game_details", { app_id: 440, detail_level: "x" })).isError).toBe(true);
  });
});
