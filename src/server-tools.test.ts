import { afterEach, describe, expect, it, vi } from "vitest";
import { connectTestClient, type FakeSteam } from "./test-helpers.js";
import { AuthError } from "./steam-client.js";

const SID = "76561198000000000";
const AUTH_TEXT = "Authorization error: Check API key or profile privacy settings";

let close: (() => Promise<void>) | undefined;
afterEach(async () => {
  await close?.();
  close = undefined;
});

async function connect(fake: FakeSteam) {
  const t = await connectTestClient(fake);
  close = t.close;
  return t;
}

const throwsAuth = () => {
  throw new AuthError();
};

describe("get_player_summary", () => {
  it("returns the first player profile", async () => {
    const getPlayerSummaries = vi.fn(async (_ids: string[]) => [{ steamid: SID, personaname: "Gabe" }]);
    const t = await connect({ getPlayerSummaries });
    const res = await t.callTool("get_player_summary", { steam_id: SID });
    expect(res.json).toEqual({ steamid: SID, personaname: "Gabe" });
    expect(getPlayerSummaries).toHaveBeenCalledWith([SID]);
  });

  it("reports an unknown player", async () => {
    const t = await connect({ getPlayerSummaries: async () => [] });
    expect((await t.callTool("get_player_summary", { steam_id: SID })).text).toBe("Player not found");
  });

  it("returns a sanitized error on AuthError", async () => {
    const t = await connect({ getPlayerSummaries: throwsAuth });
    const res = await t.callTool("get_player_summary", { steam_id: SID });
    expect(res.isError).toBe(true);
    expect(res.text).toBe(AUTH_TEXT);
  });
});

describe("get_friends_list", () => {
  const friends = [
    { steamid: "1", relationship: "friend", friend_since: 1700000000, personaname: "A", personastate: 1 },
    { steamid: "2", relationship: "friend", friend_since: 0, personaname: "B", personastate: 3 },
    { steamid: "3", relationship: "friend", friend_since: 0 },
  ];

  it("maps persona state, converts dates and passes include_info", async () => {
    const getFriendList = vi.fn(async (_id: string, _info?: boolean) => friends);
    const t = await connect({ getFriendList });
    const json = (await t.callTool("get_friends_list", { steam_id: SID, include_info: false })).json;
    expect(getFriendList).toHaveBeenCalledWith(SID, false);
    expect(json.friend_count).toBe(3);
    expect(json.friends[0]).toEqual({
      steam_id: "1",
      name: "A",
      relationship: "friend",
      friend_since: "2023-11-14T22:13:20.000Z",
      status: "Online",
    });
    expect(json.friends[1].status).toBe("Away");
    expect(json.friends[2].status).toBeUndefined();
  });

  it("paginates", async () => {
    const t = await connect({ getFriendList: async () => friends });
    const json = (await t.callTool("get_friends_list", { steam_id: SID, limit: 2, offset: 1 })).json;
    expect(json).toMatchObject({ friend_count: 3, returned: 2, offset: 1, has_more: false });
    const first = (await t.callTool("get_friends_list", { steam_id: SID, limit: 2 })).json;
    expect(first).toMatchObject({ returned: 2, has_more: true });
  });

  it("returns a sanitized error on AuthError", async () => {
    const t = await connect({ getFriendList: throwsAuth });
    const res = await t.callTool("get_friends_list", { steam_id: SID });
    expect(res).toMatchObject({ isError: true, text: AUTH_TEXT });
  });
});

describe("get_steam_level", () => {
  it("returns an error on AuthError", async () => {
    const t = await connect({ getSteamLevel: throwsAuth });
    expect(await t.callTool("get_steam_level", { steam_id: SID })).toMatchObject({ isError: true, text: AUTH_TEXT });
  });
});

describe("resolve_vanity_url", () => {
  it("resolves a valid vanity url", async () => {
    const t = await connect({ resolveVanityUrl: async () => SID });
    expect((await t.callTool("resolve_vanity_url", { vanity_url: "gaben" })).json).toEqual({ steam_id: SID });
  });

  it("rejects an invalid format without calling Steam", async () => {
    const resolveVanityUrl = vi.fn();
    const t = await connect({ resolveVanityUrl });
    const res = await t.callTool("resolve_vanity_url", { vanity_url: "bad name!" });
    expect(res.text).toContain("Invalid vanity URL format");
    expect(resolveVanityUrl).not.toHaveBeenCalled();
  });

  it("reports an unknown vanity url", async () => {
    const t = await connect({ resolveVanityUrl: async () => null });
    expect((await t.callTool("resolve_vanity_url", { vanity_url: "nobody" })).text).toBe("Vanity URL not found");
  });
});

describe("get_recently_played", () => {
  it("returns count and games and forwards count", async () => {
    const getRecentlyPlayedGames = vi.fn(async (_id: string, _n?: number) => [{ appid: 1 }, { appid: 2 }]);
    const t = await connect({ getRecentlyPlayedGames });
    const json = (await t.callTool("get_recently_played", { steam_id: SID, count: 5 })).json;
    expect(json).toEqual({ count: 2, games: [{ appid: 1 }, { appid: 2 }] });
    expect(getRecentlyPlayedGames).toHaveBeenCalledWith(SID, 5);
  });
});

describe("get_game_details not found", () => {
  it("reports a missing game", async () => {
    const t = await connect({ getAppDetails: async () => null });
    expect((await t.callTool("get_game_details", { app_id: 1 })).text).toBe("Game not found");
  });
});

describe("get_achievements", () => {
  it("returns achievements with paging fields", async () => {
    const achievements = [1, 2, 3].map((i) => ({ apiname: `a${i}`, achieved: 1, unlocktime: 0 }));
    const t = await connect({
      getPlayerAchievements: async () => ({ steamID: SID, gameName: "G", success: true, achievements }),
    });
    const json = (await t.callTool("get_achievements", { steam_id: SID, app_id: 1, limit: 2 })).json;
    expect(json).toMatchObject({
      steamID: SID,
      gameName: "G",
      success: true,
      achievement_count: 3,
      returned: 2,
      offset: 0,
      has_more: true,
    });
    expect(json.achievements).toHaveLength(2);
  });

  it("handles a response without achievements", async () => {
    const t = await connect({ getPlayerAchievements: async () => ({ steamID: SID, gameName: "G", success: true }) });
    const json = (await t.callTool("get_achievements", { steam_id: SID, app_id: 1 })).json;
    expect(json).toMatchObject({ achievement_count: 0, returned: 0, has_more: false, achievements: [] });
  });

  it("returns a sanitized error on AuthError", async () => {
    const t = await connect({ getPlayerAchievements: throwsAuth });
    expect(await t.callTool("get_achievements", { steam_id: SID, app_id: 1 })).toMatchObject({
      isError: true,
      text: AUTH_TEXT,
    });
  });
});

describe("get_game_stats", () => {
  it("returns the stats payload", async () => {
    const getUserStatsForGame = vi.fn(async (_id: string, _app: number) => ({ stats: [{ name: "k", value: 3 }] }));
    const t = await connect({ getUserStatsForGame });
    const res = await t.callTool("get_game_stats", { steam_id: SID, app_id: 440 });
    expect(res.json).toEqual({ stats: [{ name: "k", value: 3 }] });
    expect(getUserStatsForGame).toHaveBeenCalledWith(SID, 440);
  });
});

describe("get_global_achievement_percentages", () => {
  it("returns the percentages", async () => {
    const t = await connect({ getGlobalAchievementPercentages: async () => [{ name: "a", percent: 12.5 }] });
    const res = await t.callTool("get_global_achievement_percentages", { app_id: 440 });
    expect(res.json).toEqual([{ name: "a", percent: 12.5 }]);
  });
});

describe("get_perfect_games and get_achievement_summary paging", () => {
  const ach = (n: number) => ({
    steamID: SID,
    gameName: "G",
    success: true,
    achievements: Array.from({ length: n }, (_, i) => ({ apiname: `a${i}`, achieved: 1, unlocktime: 0 })),
  });

  it("get_perfect_games reports playtime hours and falls back to the schema game name", async () => {
    const t = await connect({
      getOwnedGames: async () => [{ appid: 1, playtime_forever: 90, has_community_visible_stats: true }],
      getPlayerAchievements: async () => ach(2),
    });
    const json = (await t.callTool("get_perfect_games", { steam_id: SID })).json;
    expect(json.games).toEqual([{ appid: 1, name: "G", achievement_count: 2, playtime_hours: 1.5 }]);
  });

  it("get_perfect_games pages the result", async () => {
    const t = await connect({
      getOwnedGames: async () =>
        [1, 2, 3].map((appid) => ({ appid, name: `N${appid}`, playtime_forever: 60, has_community_visible_stats: true })),
      getPlayerAchievements: async (_id: string, appid: number) => ach(appid),
    });
    const json = (await t.callTool("get_perfect_games", { steam_id: SID, limit: 1, offset: 1 })).json;
    expect(json).toMatchObject({ perfect_game_count: 3, returned: 1, offset: 1, has_more: true });
    expect(json.games[0].appid).toBe(2);
  });

  it("get_achievement_summary defaults to recently played games", async () => {
    const getRecentlyPlayedGames = vi.fn(async (_id: string, _n: number) => [{ appid: 7, name: "Seven" }]);
    const t = await connect({ getRecentlyPlayedGames, getPlayerAchievements: async () => ach(4) });
    const json = (await t.callTool("get_achievement_summary", { steam_id: SID })).json;
    expect(getRecentlyPlayedGames).toHaveBeenCalledWith(SID, 10);
    expect(json.summaries).toEqual([{ appid: 7, name: "Seven", unlocked: 4, total: 4, percent: 100 }]);
  });

  it("returns a sanitized error when the owned-games lookup fails", async () => {
    const t = await connect({ getOwnedGames: throwsAuth });
    expect(await t.callTool("get_perfect_games", { steam_id: SID })).toMatchObject({ isError: true, text: AUTH_TEXT });
  });
});

describe("get_inventory", () => {
  const inventory = {
    assets: [
      { assetid: "1", classid: "10", instanceid: "0", amount: "1" },
      { assetid: "2", classid: "99", instanceid: "0", amount: "3" },
    ],
    descriptions: [
      {
        classid: "10",
        instanceid: "0",
        name: "Case",
        type: "Container",
        tradable: 1,
        marketable: 0,
        tags: [{ localized_tag_name: "Rare" }],
      },
    ],
    total_inventory_count: 2,
  };

  it("merges assets with descriptions", async () => {
    const t = await connect({ getInventory: async () => inventory });
    const json = (await t.callTool("get_inventory", { steam_id: SID, app_id: 730 })).json;
    expect(json).toMatchObject({ total: 2, returned: 2, has_more: false });
    expect(json.items[0]).toEqual({
      assetid: "1",
      amount: "1",
      name: "Case",
      type: "Container",
      tradable: true,
      marketable: false,
      tags: ["Rare"],
    });
    expect(json.items[1]).toMatchObject({ assetid: "2", tradable: false, marketable: false });
    expect(json.items[1].name).toBeUndefined();
  });

  it("exposes next_cursor only when more items remain", async () => {
    const t = await connect({ getInventory: async () => ({ ...inventory, more_items: 1, last_assetid: "2" }) });
    const json = (await t.callTool("get_inventory", { steam_id: SID, app_id: 730 })).json;
    expect(json).toMatchObject({ has_more: true, next_cursor: "2" });
  });

  it("returns a sanitized error on AuthError", async () => {
    const t = await connect({ getInventory: throwsAuth });
    expect(await t.callTool("get_inventory", { steam_id: SID, app_id: 730 })).toMatchObject({
      isError: true,
      text: AUTH_TEXT,
    });
  });
});

describe.each([
  ["get_tf2_inventory", "getTF2Items"],
  ["get_csgo_inventory", "getCSGOItems"],
  ["get_dota2_inventory", "getDota2Items"],
] as const)("%s", (tool, method) => {
  const items = [{ id: 1 }, { id: 2 }, { id: 3 }];

  it("returns paged items", async () => {
    const t = await connect({ [method]: async () => items });
    const json = (await t.callTool(tool, { steam_id: SID, limit: 2, offset: 1 })).json;
    expect(json).toEqual({ item_count: 3, returned: 2, offset: 1, has_more: false, items: [{ id: 2 }, { id: 3 }] });
  });

  it("returns a sanitized error on AuthError", async () => {
    const t = await connect({ [method]: throwsAuth });
    expect(await t.callTool(tool, { steam_id: SID })).toMatchObject({ isError: true, text: AUTH_TEXT });
  });
});

describe("get_badges", () => {
  it("formats badges and converts completion times", async () => {
    const getBadges = vi.fn(async (_id: string, _names?: boolean) => ({
      badges: [{ badgeid: 1, level: 2, xp: 100, scarcity: 5, completion_time: 1700000000, appid: 440, game_name: "TF2" }],
      player_xp: 500,
      player_level: 7,
      player_xp_needed_to_level_up: 50,
    }));
    const t = await connect({ getBadges });
    const json = (await t.callTool("get_badges", { steam_id: SID, include_game_names: false })).json;
    expect(getBadges).toHaveBeenCalledWith(SID, false);
    expect(json).toMatchObject({
      player_level: 7,
      player_xp: 500,
      xp_needed_to_level_up: 50,
      badge_count: 1,
      returned: 1,
      has_more: false,
    });
    expect(json.badges[0]).toEqual({
      badge_id: 1,
      level: 2,
      xp: 100,
      scarcity: 5,
      completed: "2023-11-14T22:13:20.000Z",
      app_id: 440,
      game_name: "TF2",
    });
  });
});

describe("get_player_bans", () => {
  it("maps the ban record to snake_case", async () => {
    const t = await connect({
      getPlayerBans: async () => [
        {
          SteamId: SID,
          VACBanned: true,
          NumberOfVACBans: 1,
          NumberOfGameBans: 2,
          DaysSinceLastBan: 30,
          CommunityBanned: false,
          EconomyBan: "none",
        },
      ],
    });
    expect((await t.callTool("get_player_bans", { steam_id: SID })).json).toEqual({
      steam_id: SID,
      vac_banned: true,
      vac_ban_count: 1,
      game_ban_count: 2,
      days_since_last_ban: 30,
      community_banned: false,
      economy_ban: "none",
    });
  });

  it("reports an unknown player", async () => {
    const t = await connect({ getPlayerBans: async () => [] });
    expect((await t.callTool("get_player_bans", { steam_id: SID })).text).toBe("Player not found");
  });
});

describe("get_game_news", () => {
  it("formats news items and forwards count and max_length", async () => {
    const getNewsForApp = vi.fn(async (_app: number, _count: number, _len: number) => [
      { author: "a", date: 1700000000, url: "u", contents: "body", feedlabel: "Feed" },
    ]);
    const t = await connect({ getNewsForApp });
    const json = (await t.callTool("get_game_news", { app_id: 440, count: 3, max_length: 0 })).json;
    expect(getNewsForApp).toHaveBeenCalledWith(440, 3, 0);
    expect(json).toEqual({
      count: 1,
      items: [{ author: "a", date: "2023-11-14T22:13:20.000Z", url: "u", content: "body", feed: "Feed" }],
    });
  });
});

describe("get_player_count", () => {
  it("returns the current player count", async () => {
    const t = await connect({ getNumberOfCurrentPlayers: async () => 1234 });
    expect((await t.callTool("get_player_count", { app_id: 440 })).json).toEqual({
      app_id: 440,
      current_players: 1234,
    });
  });
});

describe("get_game_schema", () => {
  const schema = {
    gameName: "G",
    gameVersion: "2",
    availableGameStats: { achievements: [{ name: "a" }, { name: "b" }], stats: [{ name: "s" }] },
  };

  it("returns counts and details by default", async () => {
    const t = await connect({ getSchemaForGame: async () => schema });
    const json = (await t.callTool("get_game_schema", { app_id: 1 })).json;
    expect(json).toMatchObject({ game_name: "G", game_version: "2", achievement_count: 2, stat_count: 1 });
    expect(json.achievements).toHaveLength(2);
    expect(json.stats).toHaveLength(1);
  });

  it("returns only counts when include_details is false", async () => {
    const t = await connect({ getSchemaForGame: async () => schema });
    const json = (await t.callTool("get_game_schema", { app_id: 1, include_details: false })).json;
    expect(json).toEqual({ game_name: "G", game_version: "2", achievement_count: 2, stat_count: 1 });
  });

  it("reports a missing schema", async () => {
    const t = await connect({ getSchemaForGame: async () => null });
    expect((await t.callTool("get_game_schema", { app_id: 1 })).text).toBe("Game schema not found");
  });
});

describe("get_user_groups", () => {
  it("returns paged groups", async () => {
    const t = await connect({ getUserGroupList: async () => [{ gid: "1" }, { gid: "2" }] });
    const json = (await t.callTool("get_user_groups", { steam_id: SID, limit: 1 })).json;
    expect(json).toEqual({ group_count: 2, returned: 1, offset: 0, has_more: true, groups: [{ gid: "1" }] });
  });
});

describe("get_badge_progress", () => {
  it("passes badge_id and returns the progress", async () => {
    const getCommunityBadgeProgress = vi.fn(async (_id: string, _b?: number) => ({ quests: [] }));
    const t = await connect({ getCommunityBadgeProgress });
    const res = await t.callTool("get_badge_progress", { steam_id: SID, badge_id: 2 });
    expect(res.json).toEqual({ quests: [] });
    expect(getCommunityBadgeProgress).toHaveBeenCalledWith(SID, 2);
  });
});

describe("is_playing_shared_game", () => {
  it("reports a lender when the game is shared", async () => {
    const t = await connect({ isPlayingSharedGame: async () => ({ lender_steamid: "42" }) });
    expect((await t.callTool("is_playing_shared_game", { steam_id: SID, app_id: 1 })).json).toEqual({
      is_shared: true,
      lender_steam_id: "42",
    });
  });

  it("reports not shared when there is no lender", async () => {
    const t = await connect({ isPlayingSharedGame: async () => null });
    expect((await t.callTool("is_playing_shared_game", { steam_id: SID, app_id: 1 })).json).toEqual({
      is_shared: false,
    });
  });
});

describe("get_global_game_stats", () => {
  it("returns count and stats", async () => {
    const t = await connect({ getGlobalStatsForGame: async () => [{ name: "a", total: 1 }] });
    const json = (await t.callTool("get_global_game_stats", { app_id: 1, stat_names: ["a"] })).json;
    expect(json).toEqual({ count: 1, stats: [{ name: "a", total: 1 }] });
  });
});

describe("search_apps", () => {
  it("pages results and carries the explanatory note", async () => {
    const apps = [{ id: 1 }, { id: 2 }, { id: 3 }];
    const t = await connect({ searchStore: async () => ({ apps }) });
    const json = (await t.callTool("search_apps", { query: "x", limit: 2 })).json;
    expect(json).toMatchObject({ query: "x", returned: 2, offset: 0, has_more: true, apps: [{ id: 1 }, { id: 2 }] });
    expect(json.note).toContain("top-ranked storefront matches");
  });
});

describe("get_servers_at_address", () => {
  it.each(["10.0.0.1", "192.168.1.5:27015", "127.0.0.1", "not-an-ip", "169.254.169.254"])(
    "rejects %s without calling Steam",
    async (address) => {
      const getServersAtAddress = vi.fn();
      const t = await connect({ getServersAtAddress });
      const res = await t.callTool("get_servers_at_address", { address });
      expect(res.isError).toBe(true);
      expect(res.text).toContain("Private and internal IP ranges are not allowed");
      expect(getServersAtAddress).not.toHaveBeenCalled();
    }
  );

  it("returns paged servers for a public address", async () => {
    const getServersAtAddress = vi.fn(async (_a: string) => [{ addr: "a" }, { addr: "b" }]);
    const t = await connect({ getServersAtAddress });
    const json = (await t.callTool("get_servers_at_address", { address: "203.0.113.1:27015", limit: 1 })).json;
    expect(getServersAtAddress).toHaveBeenCalledWith("203.0.113.1:27015");
    expect(json).toEqual({ server_count: 2, returned: 1, offset: 0, has_more: true, servers: [{ addr: "a" }] });
  });
});

describe("check_app_update", () => {
  it("returns the update status fields", async () => {
    const upToDateCheck = vi.fn(async (_a: number, _v: number) => ({
      up_to_date: false,
      version_is_listable: true,
      required_version: 9,
      message: "update",
      extra: "dropped",
    }));
    const t = await connect({ upToDateCheck });
    const res = await t.callTool("check_app_update", { app_id: 440, version: 5 });
    expect(res.json).toEqual({
      up_to_date: false,
      version_is_listable: true,
      required_version: 9,
      message: "update",
    });
    expect(upToDateCheck).toHaveBeenCalledWith(440, 5);
  });
});

describe("get_wishlist", () => {
  it("sorts by priority and converts dates", async () => {
    const getWishlist = vi.fn(async (_id: string, _n?: boolean) => [
      { appid: 2, name: "B", priority: 5, date_added: 1700000000 },
      { appid: 1, name: "A", priority: 1, date_added: 0 },
    ]);
    const t = await connect({ getWishlist });
    const json = (await t.callTool("get_wishlist", { steam_id: SID, include_names: false })).json;
    expect(getWishlist).toHaveBeenCalledWith(SID, false);
    expect(json.wishlist_count).toBe(2);
    expect(json.items.map((i: any) => i.appid)).toEqual([1, 2]);
    expect(json.items[1].date_added).toBe("2023-11-14T22:13:20.000Z");
  });

  it("returns a sanitized error on AuthError", async () => {
    const t = await connect({ getWishlist: throwsAuth });
    expect(await t.callTool("get_wishlist", { steam_id: SID })).toMatchObject({ isError: true, text: AUTH_TEXT });
  });
});

describe("get_wishlist_item_count", () => {
  it("returns the count", async () => {
    const t = await connect({ getWishlistItemCount: async () => 99 });
    expect((await t.callTool("get_wishlist_item_count", { app_id: 440 })).json).toEqual({
      app_id: 440,
      wishlist_count: 99,
    });
  });
});

describe("get_trade_offers", () => {
  const offer = (id: string, other: number, state = 2) => ({
    tradeofferid: id,
    accountid_other: other,
    message: "",
    trade_offer_state: state,
    items_to_give: [{}, {}],
    is_our_offer: true,
    time_created: 1700000000,
    expiration_time: 1700000100,
  });

  it("merges sent and received offers, resolves partner names and formats fields", async () => {
    const getPlayerSummaries = vi.fn(async (_ids: string[]) => [
      { steamid: "76561197960266962", personaname: "Partner" },
    ]);
    const getTradeOffers = vi.fn(async (_s: boolean, _r: boolean, _a: boolean) => ({
      trade_offers_sent: [offer("1", 1234)],
      trade_offers_received: [offer("2", 1234, 99)],
    }));
    const t = await connect({ getTradeOffers, getPlayerSummaries });
    const json = (await t.callTool("get_trade_offers", { get_sent: true, get_received: false, active_only: false })).json;
    expect(getTradeOffers).toHaveBeenCalledWith(true, false, false);
    expect(getPlayerSummaries).toHaveBeenCalledWith(["76561197960266962"]);
    expect(json).toMatchObject({ trade_offer_count: 2, sent_count: 1, received_count: 1, returned: 2, has_more: false });
    expect(json.offers[0]).toEqual({
      offer_id: "1",
      direction: "sent",
      partner_name: "Partner",
      partner_steam_id: "76561197960266962",
      message: "(no message)",
      state: "Active",
      items_to_give: 2,
      items_to_receive: 0,
      is_our_offer: true,
      created: "2023-11-14T22:13:20.000Z",
      expires: "2023-11-14T22:15:00.000Z",
    });
    expect(json.offers[1]).toMatchObject({ direction: "received", state: "Unknown" });
  });

  it("pages offers", async () => {
    const t = await connect({
      getTradeOffers: async () => ({ trade_offers_sent: [offer("1", 1), offer("2", 1), offer("3", 1)] }),
    });
    const json = (await t.callTool("get_trade_offers", { include_partner_names: false, limit: 2 })).json;
    expect(json).toMatchObject({ trade_offer_count: 3, returned: 2, has_more: true });
  });

  it("returns a sanitized error on AuthError", async () => {
    const t = await connect({ getTradeOffers: throwsAuth });
    expect(await t.callTool("get_trade_offers")).toMatchObject({ isError: true, text: AUTH_TEXT });
  });
});

describe("get_trade_offers_summary", () => {
  it("maps summary counters", async () => {
    const t = await connect({
      getTradeOffersSummary: async () => ({
        pending_received_count: 1,
        new_received_count: 2,
        updated_received_count: 3,
        pending_sent_count: 4,
        escrow_received_count: 5,
        escrow_sent_count: 6,
      }),
    });
    expect((await t.callTool("get_trade_offers_summary")).json).toEqual({
      pending_received: 1,
      new_received: 2,
      updated_received: 3,
      pending_sent: 4,
      escrow_received: 5,
      escrow_sent: 6,
    });
  });
});

describe("get_trade_history", () => {
  const trades = [1, 2, 3].map((i) => ({
    tradeid: `t${i}`,
    steamid_other: `7656119800000000${i}`,
    time_init: 1700000000,
    status: 3,
    assets_given: [{}],
  }));

  it("fetches offset + page, slices, resolves partner names and flags has_more", async () => {
    const getTradeHistory = vi.fn(async (_n: number, _f: boolean, _d: boolean) => ({
      total_trades: 10,
      more: false,
      trades,
    }));
    const getPlayerSummaries = vi.fn(async (_ids: string[]) => [
      { steamid: "76561198000000002", personaname: "Two" },
    ]);
    const t = await connect({ getTradeHistory, getPlayerSummaries });
    const json = (await t.callTool("get_trade_history", { max_trades: 1, offset: 1, include_failed: true })).json;
    expect(getTradeHistory).toHaveBeenCalledWith(2, true, true);
    expect(getPlayerSummaries).toHaveBeenCalledWith(["76561198000000002"]);
    expect(json).toMatchObject({ total_trades: 10, trade_count: 3, returned: 1, offset: 1, has_more: true });
    expect(json.trades[0]).toMatchObject({
      trade_id: "t2",
      time: "2023-11-14T22:13:20.000Z",
      items_given: 1,
      items_received: 0,
      partner_name: "Two",
    });
  });

  it("skips partner lookups when disabled and honours upstream more", async () => {
    const getPlayerSummaries = vi.fn();
    const t = await connect({
      getTradeHistory: async () => ({ total_trades: 3, more: true, trades }),
      getPlayerSummaries,
    });
    const json = (await t.callTool("get_trade_history", { include_partner_names: false, max_trades: 5 })).json;
    expect(getPlayerSummaries).not.toHaveBeenCalled();
    expect(json).toMatchObject({ returned: 3, has_more: true });
  });

  it("returns a sanitized error on AuthError", async () => {
    const t = await connect({ getTradeHistory: throwsAuth });
    expect(await t.callTool("get_trade_history")).toMatchObject({ isError: true, text: AUTH_TEXT });
  });
});
