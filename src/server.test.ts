import { afterEach, describe, expect, it, vi } from "vitest";
import { connectTestClient } from "./test-helpers.js";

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

describe("createServer", () => {
  let close: (() => Promise<void>) | undefined;
  afterEach(async () => {
    await close?.();
    close = undefined;
  });

  it("registers all 34 tools", async () => {
    const t = await connectTestClient({});
    close = t.close;
    const { tools } = await t.client.listTools();
    expect(tools.map((x) => x.name).sort()).toEqual([...TOOL_NAMES].sort());
  });

  it("gives every tool a title and read-only, open-world annotations", async () => {
    const t = await connectTestClient({});
    close = t.close;
    const { tools } = await t.client.listTools();
    expect(tools).toHaveLength(TOOL_NAMES.length);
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
