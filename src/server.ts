import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { SteamClient } from "./steam-client.js";
import { registerStoreTools } from "./tools/store.js";
import { registerWorkshopTools } from "./tools/workshop.js";
import { registerTradeMarketTools } from "./tools/trade-market.js";
import {
  resolveSteamId,
  isValidVanityUrl,
  isValidServerAddress,
  steamIdSchema,
  languageSchema,
  countryCodeSchema,
  getPersonaState,
  accountIdToSteamId,
  paginate,
  offsetSchema,
  limitSchema,
  withErrorHandling,
  jsonResult,
  parallelMap,
  isScanFailure,
  INCOMPLETE_SCAN_NOTE,
  INCOMPLETE_SUMMARY_NOTE,
  TRADE_OFFER_STATES,
  STEAM_ID_BASE,
  describeTradeItems,
  iso,
  shapeHistoryTrade,
  READ_ONLY_ANNOTATIONS,
} from "./helpers.js";

// The subset of the store appdetails payload used by the summary view.
interface AppDetailsFields {
  steam_appid?: number;
  name?: string;
  type?: string;
  is_free?: boolean;
  short_description?: string;
  developers?: string[];
  publishers?: string[];
  release_date?: { coming_soon?: boolean; date?: string };
  price_overview?: {
    currency?: string;
    initial_formatted?: string;
    final_formatted?: string;
    discount_percent?: number;
  };
  platforms?: { windows?: boolean; mac?: boolean; linux?: boolean };
  genres?: Array<{ description?: string } | null>;
  categories?: Array<{ description?: string } | null>;
  metacritic?: { score?: number };
  recommendations?: { total?: number };
  achievements?: { total?: number };
  dlc?: unknown[];
  required_age?: number | string;
  website?: string | null;
  header_image?: string;
}

export interface ServerOptions {
  defaultSteamId?: string;
  version: string;
}

export function createServer(steam: SteamClient, options: ServerOptions): McpServer {
  const getSteamId = (id?: string) => resolveSteamId(id, options.defaultSteamId);

  const server = new McpServer({
    name: "steam-mcp-server",
    version: options.version,
  });

  server.registerTool(
    "get_player_summary",
    {
      title: "Get Player Summary",
      description: "Get Steam player profile information including name, avatar, status, and current game",
      inputSchema: {
        steam_id: steamIdSchema,
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    withErrorHandling(async ({ steam_id }) => {
      const players = await steam.getPlayerSummaries([getSteamId(steam_id)]);
      if (players.length === 0) {
        return { content: [{ type: "text", text: "Player not found" }] };
      }
      return {
        content: [{ type: "text", text: JSON.stringify(players[0], null, 2) }],
      };
    })
  );

  server.registerTool(
    "get_friends_list",
    {
      title: "Get Friends List",
      description: "Get a player's Steam friends list with names and relationship info. Use offset/limit to page through large lists.",
      inputSchema: {
        steam_id: steamIdSchema,
        include_info: z
          .boolean()
          .optional()
          .default(true)
          .describe("Include friend names and online status (default: true)"),
        limit: limitSchema(100),
        offset: offsetSchema,
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    withErrorHandling(async ({ steam_id, include_info, limit, offset }) => {
      const friends = await steam.getFriendList(getSteamId(steam_id), include_info);

      const formatted = friends.map((f) => ({
        steam_id: f.steamid,
        name: f.personaname,
        relationship: f.relationship,
        friend_since: new Date(f.friend_since * 1000).toISOString(),
        status: f.personastate !== undefined ? getPersonaState(f.personastate) : undefined,
      }));

      const { page, total, returned, has_more } = paginate(formatted, offset, limit);
      return jsonResult({
        friend_count: total,
        returned,
        offset,
        has_more,
        friends: page,
      });
    })
  );

  server.registerTool(
    "get_steam_level",
    {
      title: "Get Steam Level",
      description: "Get a player's Steam account level",
      inputSchema: {
        steam_id: steamIdSchema,
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    withErrorHandling(async ({ steam_id }) => {
      const level = await steam.getSteamLevel(getSteamId(steam_id));
      return {
        content: [{ type: "text", text: JSON.stringify({ steam_level: level }) }],
      };
    })
  );

  server.registerTool(
    "resolve_vanity_url",
    {
      title: "Resolve Vanity URL",
      description: "Convert a Steam vanity URL (custom profile name) to a 64-bit Steam ID",
      inputSchema: {
        vanity_url: z
          .string()
          .min(1)
          .max(32)
          .describe("The vanity URL part (e.g., 'gaben' from steamcommunity.com/id/gaben)"),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    withErrorHandling(async ({ vanity_url }) => {
      // Security: Validate vanity URL format
      if (!isValidVanityUrl(vanity_url)) {
        return {
          content: [{ type: "text", text: "Invalid vanity URL format. Use only letters, numbers, underscores, and hyphens (1-32 characters)." }],
        };
      }
      const steamId = await steam.resolveVanityUrl(vanity_url);
      if (!steamId) {
        return { content: [{ type: "text", text: "Vanity URL not found" }] };
      }
      return {
        content: [{ type: "text", text: JSON.stringify({ steam_id: steamId }) }],
      };
    })
  );

  // === Library Tools ===

  server.registerTool(
    "get_owned_games",
    {
      title: "Get Owned Games",
      description: "Get games owned by a player with playtime statistics (100 per page by default; use limit/offset for pagination). Pass app_ids to check whether the player owns specific games; not_owned lists the requested app_ids Steam did not return (not owned, a private profile, or hidden/unvetted apps unless include_unvetted_apps is true).",
      inputSchema: {
        steam_id: steamIdSchema,
        include_free_games: z
          .boolean()
          .optional()
          .default(true)
          .describe("Include free-to-play games"),
        limit: limitSchema(100),
        offset: offsetSchema,
        app_ids: z
          .array(z.number().int().positive())
          .min(1)
          .max(100)
          .optional()
          .describe("Only return these app IDs — use to check whether the player owns specific games. IDs Steam does not return (not owned, private profile, or hidden/unvetted apps unless include_unvetted_apps is true) are listed in not_owned"),
        include_unvetted_apps: z
          .boolean()
          .optional()
          .default(false)
          .describe("Include apps Steam hides by default (e.g. unreleased or playtest apps)"),
        sort_by: z
          .enum(["playtime", "name", "recent"])
          .optional()
          .default("playtime")
          .describe("Sort order: playtime (desc), name (asc), or recent (by 2-week playtime)"),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    withErrorHandling(async ({ steam_id, include_free_games, limit, offset, app_ids, include_unvetted_apps, sort_by }) => {
      const games = await steam.getOwnedGames(getSteamId(steam_id), {
        includePlayedFreeGames: include_free_games,
        appIds: app_ids,
        includeUnvettedApps: include_unvetted_apps,
      });

      // Sort
      if (sort_by === "name") {
        games.sort((a, b) => (a.name ?? "").localeCompare(b.name ?? ""));
      } else if (sort_by === "recent") {
        games.sort((a, b) => (b.playtime_2weeks ?? 0) - (a.playtime_2weeks ?? 0));
      } else {
        games.sort((a, b) => b.playtime_forever - a.playtime_forever);
      }

      const { page, total, returned, has_more } = paginate(games, offset, limit);
      const owned = new Set(games.map((g) => g.appid));
      return jsonResult({
        total_games: total,
        returned,
        offset,
        has_more,
        ...(app_ids ? { not_owned: app_ids.filter((id) => !owned.has(id)) } : {}),
        games: page,
      });
    })
  );

  server.registerTool(
    "get_recently_played",
    {
      title: "Get Recently Played",
      description: "Get games played by a user in the last two weeks",
      inputSchema: {
        steam_id: steamIdSchema,
        count: z
          .number()
          .int()
          .min(1)
          .max(50)
          .optional()
          .default(10)
          .describe("Maximum number of games to return (default 10, max 50)"),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    withErrorHandling(async ({ steam_id, count }) => {
      const games = await steam.getRecentlyPlayedGames(getSteamId(steam_id), count);
      return jsonResult({ count: games.length, games });
    })
  );

  server.registerTool(
    "get_game_details",
    {
      title: "Get Game Details",
      description:
        "Get information about a Steam game. By default returns a compact summary (name, price, platforms, genres, review scores, etc.); set detail_level to 'full' for the complete store payload including long HTML descriptions and system requirements.",
      inputSchema: {
        app_id: z.number().int().positive().describe("Steam application ID"),
        country_code: z
          .string()
          .regex(/^[A-Za-z]{2}$/, "Must be a two-letter country code, e.g. US")
          .optional()
          .describe("Two-letter country code for pricing; omit to let Steam choose by region"),
        language: z
          .string()
          .regex(/^[a-z_]+$/, "Must be a lowercase Steam language name, e.g. english")
          .optional()
          .describe("Steam language name for localized text; omit to let Steam choose by region"),
        detail_level: z
          .enum(["summary", "full"])
          .optional()
          .default("summary")
          .describe("summary (default) is compact; full returns the raw store payload"),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    withErrorHandling(async ({ app_id, country_code, language, detail_level }) => {
      const details = await steam.getAppDetails(app_id, { countryCode: country_code, language });
      if (!details) {
        return { content: [{ type: "text", text: "Game not found" }] };
      }
      if (detail_level === "full") {
        return {
          content: [{ type: "text", text: JSON.stringify(details, null, 2) }],
        };
      }
      const d = details as AppDetailsFields;
      const price = d.price_overview;
      const descriptions = (list: Array<{ description?: string } | null> | undefined): string[] =>
        Array.isArray(list)
          ? list.flatMap((x) => (typeof x?.description === "string" ? [x.description] : []))
          : [];
      return jsonResult({
        app_id: d.steam_appid ?? app_id,
        name: d.name ?? null,
        type: d.type ?? null,
        is_free: d.is_free ?? null,
        short_description: d.short_description ?? null,
        developers: d.developers ?? [],
        publishers: d.publishers ?? [],
        release_date: d.release_date
          ? { coming_soon: d.release_date.coming_soon ?? null, date: d.release_date.date ?? null }
          : null,
        price: price
          ? {
              currency: price.currency ?? null,
              initial_formatted: price.initial_formatted ?? null,
              final_formatted: price.final_formatted ?? null,
              discount_percent: price.discount_percent ?? null,
            }
          : null,
        platforms: d.platforms ?? null,
        genres: descriptions(d.genres),
        categories: descriptions(d.categories),
        metacritic_score: d.metacritic?.score ?? null,
        recommendations: d.recommendations?.total ?? null,
        achievement_count: d.achievements?.total ?? null,
        dlc_count: Array.isArray(d.dlc) ? d.dlc.length : 0,
        required_age: d.required_age ?? null,
        website: d.website ?? null,
        header_image: d.header_image ?? null,
        store_url: `https://store.steampowered.com/app/${app_id}`,
      });
    })
  );

  // === Achievement & Stats Tools ===

  server.registerTool(
    "get_achievements",
    {
      title: "Get Achievements",
      description: "Get a player's achievements for a specific game. Use offset/limit to page through games with many achievements.",
      inputSchema: {
        steam_id: steamIdSchema,
        app_id: z.number().int().positive().describe("Steam application ID"),
        limit: limitSchema(50),
        offset: offsetSchema,
        language: languageSchema,
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    withErrorHandling(async ({ steam_id, app_id, limit, offset, language }) => {
      const result = await steam.getPlayerAchievements(getSteamId(steam_id), app_id, language);
      const { page, total, returned, has_more } = paginate(
        result.achievements ?? [],
        offset,
        limit
      );
      return jsonResult({
        steamID: result.steamID,
        gameName: result.gameName,
        success: result.success,
        achievement_count: total,
        returned,
        offset,
        has_more,
        achievements: page,
      });
    })
  );

  server.registerTool(
    "get_game_stats",
    {
      title: "Get Game Stats",
      description: "Get a player's statistics for a specific game",
      inputSchema: {
        steam_id: steamIdSchema,
        app_id: z.number().int().positive().describe("Steam application ID"),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    withErrorHandling(async ({ steam_id, app_id }) => {
      const stats = await steam.getUserStatsForGame(getSteamId(steam_id), app_id);
      return {
        content: [{ type: "text", text: JSON.stringify(stats, null, 2) }],
      };
    })
  );

  server.registerTool(
    "get_global_achievement_percentages",
    {
      title: "Get Global Achievement Percentages",
      description: "Get global achievement unlock percentages for a game",
      inputSchema: {
        app_id: z.number().int().positive().describe("Steam application ID"),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    withErrorHandling(async ({ app_id }) => {
      const achievements = await steam.getGlobalAchievementPercentages(app_id);
      return {
        content: [{ type: "text", text: JSON.stringify(achievements, null, 2) }],
      };
    })
  );

  server.registerTool(
    "get_perfect_games",
    {
      title: "Get Perfect Games",
      description: "Get games where the player has unlocked ALL achievements (100% completion). Scans the library (bounded by max_games), most-played games first; scan_truncated reports when games were left out and failed_checks reports games that could not be checked. Use offset/limit to page the results.",
      inputSchema: {
        steam_id: steamIdSchema,
        max_games: z
          .number()
          .int()
          .min(1)
          .max(1000)
          .optional()
          .default(500)
          .describe("Max games to scan for achievements (default 500, max 1000)"),
        limit: limitSchema(50),
        offset: offsetSchema,
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    withErrorHandling(async ({ steam_id, max_games, limit, offset }) => {
      const id = getSteamId(steam_id);
      const games = await steam.getOwnedGames(id);

      // Filter to games that have achievements AND have been played, then cap the
      // scan to bound the number of upstream calls.
      // Most-played games are scanned first so truncation drops the least relevant ones.
      const eligible = games
        .filter((g) => g.has_community_visible_stats && g.playtime_forever > 0)
        .sort((a, b) => b.playtime_forever - a.playtime_forever);
      const gamesWithAchievements = eligible.slice(0, max_games);
      let failedChecks = 0;

      // Process in parallel with concurrency limit of 10
      const perfectGames = await parallelMap(
        gamesWithAchievements,
        async (game) => {
          try {
            const achievements = await steam.getPlayerAchievements(id, game.appid);
            if (achievements.success && achievements.achievements?.length > 0) {
              const total = achievements.achievements.length;
              const unlocked = achievements.achievements.filter((a) => a.achieved === 1).length;
              if (unlocked === total) {
                return {
                  appid: game.appid,
                  name: game.name ?? achievements.gameName,
                  achievement_count: total,
                  playtime_hours: Math.round((game.playtime_forever / 60) * 10) / 10,
                };
              }
            }
          } catch (error) {
            // Transient failures are counted; any other error means no achievements or a private profile.
            if (isScanFailure(error)) failedChecks++;
          }
          return null;
        },
        10
      );

      // Sort by achievement count descending
      perfectGames.sort((a, b) => b.achievement_count - a.achievement_count);

      const { page, total, returned, has_more } = paginate(perfectGames, offset, limit);
      return jsonResult({
        perfect_game_count: total,
        returned,
        offset,
        has_more,
        games_eligible: eligible.length,
        games_scanned: gamesWithAchievements.length,
        scan_truncated: eligible.length > max_games,
        failed_checks: failedChecks,
        ...(failedChecks > 0 ? { note: INCOMPLETE_SCAN_NOTE } : {}),
        games: page,
      });
    })
  );

  server.registerTool(
    "get_achievement_summary",
    {
      title: "Get Achievement Summary",
      description: "Get a summary of achievement progress across all games or specific games",
      inputSchema: {
        steam_id: steamIdSchema,
        app_ids: z
          .array(z.number().int().positive())
          .max(50)
          .optional()
          .describe("Specific app IDs to check, max 50 (if omitted, checks recently played games)"),
        limit: limitSchema(50),
        offset: offsetSchema,
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    withErrorHandling(async ({ steam_id, app_ids, limit, offset }) => {
      const id = getSteamId(steam_id);

      let gamesToCheck: Array<{ appid: number; name?: string }>;

      if (app_ids && app_ids.length > 0) {
        gamesToCheck = app_ids.map((appid) => ({ appid }));
      } else {
        // Default to recently played
        const recent = await steam.getRecentlyPlayedGames(id, 10);
        gamesToCheck = recent;
      }

      let failedChecks = 0;

      // Process in parallel with concurrency limit of 10
      const summaries = await parallelMap(
        gamesToCheck,
        async (game) => {
          try {
            const achievements = await steam.getPlayerAchievements(id, game.appid);
            if (achievements.success && achievements.achievements?.length > 0) {
              const total = achievements.achievements.length;
              const unlocked = achievements.achievements.filter((a) => a.achieved === 1).length;
              return {
                appid: game.appid,
                name: game.name ?? achievements.gameName,
                unlocked,
                total,
                percent: Math.round((unlocked / total) * 100),
              };
            }
          } catch (error) {
            // Transient failures are counted; any other error means no achievements or a private profile.
            if (isScanFailure(error)) failedChecks++;
          }
          return null;
        },
        10
      );

      const { page, total, returned, has_more } = paginate(summaries, offset, limit);
      return jsonResult({
        game_count: total,
        returned,
        offset,
        has_more,
        failed_checks: failedChecks,
        ...(failedChecks > 0 ? { note: INCOMPLETE_SUMMARY_NOTE } : {}),
        summaries: page,
      });
    })
  );

  // === Inventory Tools ===

  server.registerTool(
    "get_inventory",
    {
      title: "Get Inventory",
      description: "Get a player's inventory for any game (requires public profile). Pass next_cursor from a previous call as start_assetid to fetch the next page.",
      inputSchema: {
        steam_id: steamIdSchema,
        app_id: z.number().int().positive().describe("Steam application ID (e.g., 753 for Steam, 730 for CS2)"),
        context_id: z
          .number()
          .int()
          .min(0)
          .optional()
          .default(2)
          .describe("Context ID (usually 2 for most games, 6 for Steam community items)"),
        limit: z
          .number()
          .int()
          .min(1)
          .max(500)
          .optional()
          .describe("Max items to fetch per page (default 50, max 500)"),
        count: z
          .number()
          .int()
          .min(1)
          .max(500)
          .optional()
          .describe("Deprecated alias for limit (kept for backward compatibility)"),
        start_assetid: z
          .string()
          .regex(/^\d+$/)
          .optional()
          .describe("Steam-native cursor: pass next_cursor from a previous page to continue"),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    withErrorHandling(async ({ steam_id, app_id, context_id, limit, count, start_assetid }) => {
      // The Steam inventory endpoint is cursor-based (start_assetid), not offset-based.
      const effective = limit ?? count ?? 50;
      const inventory = await steam.getInventory(
        getSteamId(steam_id),
        app_id,
        context_id,
        effective,
        start_assetid
      );

      // Merge assets with descriptions for easier consumption
      const items = inventory.assets.map((asset) => {
        const desc = inventory.descriptions.find(
          (d) => d.classid === asset.classid && d.instanceid === asset.instanceid
        );
        return {
          assetid: asset.assetid,
          amount: asset.amount,
          name: desc?.name,
          type: desc?.type,
          tradable: desc?.tradable === 1,
          marketable: desc?.marketable === 1,
          tags: desc?.tags?.map((t) => t.localized_tag_name),
        };
      });

      return jsonResult({
        total: inventory.total_inventory_count,
        returned: items.length,
        has_more: Boolean(inventory.more_items),
        next_cursor: inventory.more_items ? inventory.last_assetid : undefined,
        items,
      });
    })
  );

  server.registerTool(
    "get_tf2_inventory",
    {
      title: "Get TF2 Inventory",
      description: "Get a player's Team Fortress 2 inventory (via official API). Use offset/limit to page.",
      inputSchema: {
        steam_id: steamIdSchema,
        limit: limitSchema(50, 500),
        offset: offsetSchema,
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    withErrorHandling(async ({ steam_id, limit, offset }) => {
      const all = await steam.getTF2Items(getSteamId(steam_id));
      const { page, total, returned, has_more } = paginate(all, offset, limit);
      return jsonResult({ item_count: total, returned, offset, has_more, items: page });
    })
  );

  server.registerTool(
    "get_csgo_inventory",
    {
      title: "Get CS2/CSGO Inventory",
      description: "Get a player's CS2/CSGO inventory (via official API). Use offset/limit to page.",
      inputSchema: {
        steam_id: steamIdSchema,
        limit: limitSchema(50, 500),
        offset: offsetSchema,
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    withErrorHandling(async ({ steam_id, limit, offset }) => {
      const all = await steam.getCSGOItems(getSteamId(steam_id));
      const { page, total, returned, has_more } = paginate(all, offset, limit);
      return jsonResult({ item_count: total, returned, offset, has_more, items: page });
    })
  );

  server.registerTool(
    "get_dota2_inventory",
    {
      title: "Get Dota 2 Inventory",
      description: "Get a player's Dota 2 inventory (via official API). Use offset/limit to page.",
      inputSchema: {
        steam_id: steamIdSchema,
        limit: limitSchema(50, 500),
        offset: offsetSchema,
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    withErrorHandling(async ({ steam_id, limit, offset }) => {
      const all = await steam.getDota2Items(getSteamId(steam_id));
      const { page, total, returned, has_more } = paginate(all, offset, limit);
      return jsonResult({ item_count: total, returned, offset, has_more, items: page });
    })
  );

  // === Badge & Profile Tools ===

  server.registerTool(
    "get_badges",
    {
      title: "Get Badges",
      description: "Get a player's Steam badges with game names, XP, and level progression",
      inputSchema: {
        steam_id: steamIdSchema,
        include_game_names: z
          .boolean()
          .optional()
          .default(true)
          .describe("Include game names for game badges (default: true)"),
        limit: limitSchema(50),
        offset: offsetSchema,
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    withErrorHandling(async ({ steam_id, include_game_names, limit, offset }) => {
      const badges = await steam.getBadges(getSteamId(steam_id), include_game_names);

      const formattedBadges = badges.badges.map((b) => ({
        badge_id: b.badgeid,
        level: b.level,
        xp: b.xp,
        scarcity: b.scarcity,
        completed: new Date(b.completion_time * 1000).toISOString(),
        app_id: b.appid,
        game_name: b.game_name,
      }));

      const { page, total, returned, has_more } = paginate(formattedBadges, offset, limit);
      return jsonResult({
        player_level: badges.player_level,
        player_xp: badges.player_xp,
        xp_needed_to_level_up: badges.player_xp_needed_to_level_up,
        badge_count: total,
        returned,
        offset,
        has_more,
        badges: page,
      });
    })
  );

  server.registerTool(
    "get_player_bans",
    {
      title: "Get Player Bans",
      description: "Check if a player has VAC bans, game bans, or trade bans",
      inputSchema: {
        steam_id: steamIdSchema,
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    withErrorHandling(async ({ steam_id }) => {
      const bans = await steam.getPlayerBans([getSteamId(steam_id)]);
      if (bans.length === 0) {
        return { content: [{ type: "text", text: "Player not found" }] };
      }
      const ban = bans[0];
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                steam_id: ban.SteamId,
                vac_banned: ban.VACBanned,
                vac_ban_count: ban.NumberOfVACBans,
                game_ban_count: ban.NumberOfGameBans,
                days_since_last_ban: ban.DaysSinceLastBan,
                community_banned: ban.CommunityBanned,
                economy_ban: ban.EconomyBan,
              },
              null,
              2
            ),
          },
        ],
      };
    })
  );

  // === Game Info Tools ===

  server.registerTool(
    "get_game_news",
    {
      title: "Get Game News",
      description: "Get latest news and patch notes for a game",
      inputSchema: {
        app_id: z.number().int().positive().describe("Steam application ID"),
        count: z
          .number()
          .int()
          .min(1)
          .max(50)
          .optional()
          .default(5)
          .describe("Number of news items to return (default 5, max 50)"),
        max_length: z
          .number()
          .int()
          .min(0)
          .max(10000)
          .optional()
          .default(1000)
          .describe("Max length of content (default 1000, 0 for full content)"),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    withErrorHandling(async ({ app_id, count, max_length }) => {
      const news = await steam.getNewsForApp(app_id, count, max_length);
      const formatted = news.map((item) => ({
        title: item.title,
        author: item.author,
        date: new Date(item.date * 1000).toISOString(),
        url: item.url,
        content: item.contents,
        feed: item.feedlabel,
      }));
      return jsonResult({ count: formatted.length, items: formatted });
    })
  );

  server.registerTool(
    "get_player_count",
    {
      title: "Get Player Count",
      description: "Get the current number of players in a game",
      inputSchema: {
        app_id: z.number().int().positive().describe("Steam application ID"),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    withErrorHandling(async ({ app_id }) => {
      const count = await steam.getNumberOfCurrentPlayers(app_id);
      return jsonResult({ app_id, current_players: count });
    })
  );

  server.registerTool(
    "get_game_schema",
    {
      title: "Get Game Schema",
      description: "Get the achievement and stat schema for a game (names, descriptions, icons). Set include_details=false for just the counts.",
      inputSchema: {
        app_id: z.number().int().positive().describe("Steam application ID"),
        include_details: z
          .boolean()
          .optional()
          .default(true)
          .describe("Include full achievement/stat arrays (default true); false returns only counts"),
        language: languageSchema,
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    withErrorHandling(async ({ app_id, include_details, language }) => {
      const schema = await steam.getSchemaForGame(app_id, language);
      if (!schema) {
        return { content: [{ type: "text", text: "Game schema not found" }] };
      }
      const stats = schema.availableGameStats ?? {};
      return jsonResult({
        game_name: schema.gameName,
        game_version: schema.gameVersion,
        achievement_count: stats.achievements?.length ?? 0,
        stat_count: stats.stats?.length ?? 0,
        achievements: include_details ? (stats.achievements ?? []) : undefined,
        stats: include_details ? (stats.stats ?? []) : undefined,
      });
    })
  );

  // === Additional Profile Tools ===

  server.registerTool(
    "get_user_groups",
    {
      title: "Get User Groups",
      description: "Get the Steam groups a player is a member of. Use offset/limit to page.",
      inputSchema: {
        steam_id: steamIdSchema,
        limit: limitSchema(50),
        offset: offsetSchema,
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    withErrorHandling(async ({ steam_id, limit, offset }) => {
      const groups = await steam.getUserGroupList(getSteamId(steam_id));
      const { page, total, returned, has_more } = paginate(groups, offset, limit);
      return jsonResult({ group_count: total, returned, offset, has_more, groups: page });
    })
  );

  server.registerTool(
    "get_badge_progress",
    {
      title: "Get Badge Progress",
      description: "Get progress on community badge crafting (trading cards)",
      inputSchema: {
        steam_id: steamIdSchema,
        badge_id: z
          .number()
          .int()
          .positive()
          .optional()
          .describe("Specific badge ID to check (omit for all badges)"),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    withErrorHandling(async ({ steam_id, badge_id }) => {
      const progress = await steam.getCommunityBadgeProgress(
        getSteamId(steam_id),
        badge_id
      );
      return jsonResult(progress);
    })
  );

  server.registerTool(
    "is_playing_shared_game",
    {
      title: "Is Playing Shared Game",
      description: "Check if a player is currently playing a game via Steam Family Sharing",
      inputSchema: {
        steam_id: steamIdSchema,
        app_id: z.number().int().positive().describe("App ID of the game being played"),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    withErrorHandling(async ({ steam_id, app_id }) => {
      const info = await steam.isPlayingSharedGame(getSteamId(steam_id), app_id);
      if (info) {
        return jsonResult({ is_shared: true, lender_steam_id: info.lender_steamid });
      }
      return jsonResult({ is_shared: false });
    })
  );

  // === Global Stats Tools ===

  server.registerTool(
    "get_global_game_stats",
    {
      title: "Get Global Game Stats",
      description: "Get global aggregated stats for a game (requires knowing stat names from schema)",
      inputSchema: {
        app_id: z.number().int().positive().describe("Steam application ID"),
        stat_names: z
          .array(z.string().min(1).max(100))
          .min(1)
          .max(50)
          .describe("Array of stat names to retrieve, max 50 (get from get_game_schema)"),
        start_date: z
          .string()
          .date()
          .optional()
          .describe("Optional start of the stats window, YYYY-MM-DD (UTC midnight)"),
        end_date: z
          .string()
          .date()
          .optional()
          .describe("Optional end of the stats window, YYYY-MM-DD. The range ends at 00:00 UTC on this date, so that day itself is excluded."),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    withErrorHandling(async ({ app_id, stat_names, start_date, end_date }) => {
      if (start_date && end_date && start_date > end_date) {
        throw new Error("start_date must not be later than end_date");
      }
      const toUnix = (d: string | undefined) => (d ? Math.floor(Date.parse(`${d}T00:00:00Z`) / 1000) : undefined);
      const stats = await steam.getGlobalStatsForGame(app_id, stat_names, toUnix(start_date), toUnix(end_date));
      return jsonResult({ count: stats.length, stats });
    })
  );

  // === App Discovery Tools ===

  server.registerTool(
    "search_apps",
    {
      title: "Search Apps",
      description: "Search for Steam apps by name. Uses Steam's relevance-ranked storefront search (returns roughly the top ~10 matches). Use offset/limit to page through them.",
      inputSchema: {
        query: z.string().min(1).max(100).describe("Search query to match against app names"),
        limit: limitSchema(25, 100),
        offset: offsetSchema,
        country_code: countryCodeSchema,
        language: languageSchema,
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    withErrorHandling(async ({ query, limit, offset, country_code, language }) => {
      const { apps } = await steam.searchStore(query, country_code.toLowerCase(), language);
      const { page, returned, has_more } = paginate(apps, offset, limit);
      return jsonResult({
        query,
        // Steam's storefront search returns only the top-ranked matches (~10), not the
        // full catalog, so this is not an exhaustive count. has_more reflects only the
        // returned set; refine the query to surface more specific apps.
        returned,
        offset,
        has_more,
        note: "Steam returns only the top-ranked storefront matches; refine the query for more specific results.",
        apps: page,
      });
    })
  );

  server.registerTool(
    "get_servers_at_address",
    {
      title: "Get Servers At Address",
      description: "Get game servers running at a specific IP address",
      inputSchema: {
        address: z.string().describe("IP address or IP:port to query (public IPs only)"),
        limit: limitSchema(50),
        offset: offsetSchema,
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    withErrorHandling(async ({ address, limit, offset }) => {
      // Security: Validate IP address format and block private/internal ranges (SSRF protection)
      if (!isValidServerAddress(address)) {
        return {
          content: [
            {
              type: "text",
              text: "Invalid address format. Must be a public IPv4 address (e.g., '203.0.113.1' or '203.0.113.1:27015'). Private and internal IP ranges are not allowed.",
            },
          ],
          isError: true,
        };
      }
      const servers = await steam.getServersAtAddress(address);
      const { page, total, returned, has_more } = paginate(servers, offset, limit);
      return jsonResult({ server_count: total, returned, offset, has_more, servers: page });
    })
  );

  server.registerTool(
    "check_app_update",
    {
      title: "Check App Update",
      description: "Check if a specific version of an app is up to date",
      inputSchema: {
        app_id: z.number().int().positive().describe("Steam application ID"),
        version: z.number().int().min(0).describe("Current version number to check"),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    withErrorHandling(async ({ app_id, version }) => {
      const info = await steam.upToDateCheck(app_id, version);
      return jsonResult({
        up_to_date: info.up_to_date,
        version_is_listable: info.version_is_listable,
        required_version: info.required_version,
        message: info.message,
      });
    })
  );

  // === Wishlist Tools ===

  server.registerTool(
    "get_wishlist",
    {
      title: "Get Wishlist",
      description: "Get a player's Steam wishlist with game names, priorities, and dates added",
      inputSchema: {
        steam_id: steamIdSchema,
        include_names: z
          .boolean()
          .optional()
          .default(true)
          .describe("Include game names (default: true)"),
        limit: limitSchema(100),
        offset: offsetSchema,
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    withErrorHandling(async ({ steam_id, include_names, limit, offset }) => {
      const wishlist = await steam.getWishlist(getSteamId(steam_id), include_names);

      // Sort by priority (lower priority number = higher on wishlist)
      const sorted = [...wishlist].sort((a, b) => a.priority - b.priority);

      const formatted = sorted.map((item) => ({
        appid: item.appid,
        name: item.name,
        priority: item.priority,
        date_added: new Date(item.date_added * 1000).toISOString(),
      }));

      const { page, total, returned, has_more } = paginate(formatted, offset, limit);
      return jsonResult({
        wishlist_count: total,
        returned,
        offset,
        has_more,
        items: page,
      });
    })
  );

  server.registerTool(
    "get_wishlist_item_count",
    {
      title: "Get Wishlist Item Count",
      description: "Get the number of users who have a specific game on their wishlist",
      inputSchema: {
        app_id: z.number().int().positive().describe("Steam application ID"),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    withErrorHandling(async ({ app_id }) => {
      const count = await steam.getWishlistItemCount(app_id);
      return jsonResult({ app_id, wishlist_count: count });
    })
  );

  // === Trade Tools ===
  server.registerTool(
    "get_trade_offers",
    {
      title: "Get Trade Offers",
      description: "Get active trade offers with partner names. Requires API key with trade permissions.",
      inputSchema: {
        get_sent: z
          .boolean()
          .optional()
          .default(true)
          .describe("Include sent trade offers"),
        get_received: z
          .boolean()
          .optional()
          .default(true)
          .describe("Include received trade offers"),
        active_only: z
          .boolean()
          .optional()
          .default(true)
          .describe("Only return active (pending) offers"),
        include_partner_names: z
          .boolean()
          .optional()
          .default(true)
          .describe("Include partner names (default: true)"),
        limit: limitSchema(50),
        offset: offsetSchema,
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    withErrorHandling(async ({ get_sent, get_received, active_only, include_partner_names, limit, offset }) => {
      const offers = await steam.getTradeOffers(get_sent, get_received, active_only);
      const sentRaw = (offers.trade_offers_sent ?? []).map((o) => ({ ...o, direction: "sent" as const }));
      const receivedRaw = (offers.trade_offers_received ?? []).map((o) => ({ ...o, direction: "received" as const }));
      const allOffers = [...sentRaw, ...receivedRaw];

      const total = allOffers.length;
      // Slice to the page BEFORE resolving partner names so enrichment only runs
      // for the offers actually returned.
      const pageRaw = allOffers.slice(offset, offset + limit);

      const partnerNames = new Map<number, string>();
      if (include_partner_names && pageRaw.length > 0) {
        const accountIds = [...new Set(pageRaw.map((o) => o.accountid_other))];
        const steamIds = accountIds.map(accountIdToSteamId);
        const summaries = await steam.getPlayerSummaries(steamIds);
        for (const player of summaries) {
          const accountId = Number(BigInt(player.steamid) - STEAM_ID_BASE);
          partnerNames.set(accountId, player.personaname);
        }
      }

      const formatOffer = (offer: {
        tradeofferid: string;
        accountid_other: number;
        message: string;
        trade_offer_state: number;
        items_to_give?: unknown[];
        items_to_receive?: unknown[];
        is_our_offer: boolean;
        time_created: number;
        expiration_time: number;
        direction: "sent" | "received";
      }) => ({
        offer_id: offer.tradeofferid,
        direction: offer.direction,
        partner_name: partnerNames.get(offer.accountid_other),
        partner_steam_id: accountIdToSteamId(offer.accountid_other),
        message: offer.message || "(no message)",
        state: TRADE_OFFER_STATES[offer.trade_offer_state] || "Unknown",
        items_to_give: offer.items_to_give?.length ?? 0,
        items_to_receive: offer.items_to_receive?.length ?? 0,
        is_our_offer: offer.is_our_offer,
        created: new Date(offer.time_created * 1000).toISOString(),
        expires: new Date(offer.expiration_time * 1000).toISOString(),
      });

      const page = pageRaw.map(formatOffer);
      return jsonResult({
        trade_offer_count: total,
        sent_count: sentRaw.length,
        received_count: receivedRaw.length,
        returned: page.length,
        offset,
        has_more: offset + page.length < total,
        truncated: offers.truncated ?? false,
        ...(offers.truncated
          ? {
              note: "Steam has more trade offers than this server pages through (10 pages); counts may be incomplete.",
            }
          : {}),
        offers: page,
      });
    })
  );

  server.registerTool(
    "get_trade_offers_summary",
    {
      title: "Get Trade Offers Summary",
      description: "Get a summary of pending trade offers (counts only). Requires API key with trade permissions.",
      inputSchema: {},
      annotations: READ_ONLY_ANNOTATIONS,
    },
    withErrorHandling(async () => {
      const summary = await steam.getTradeOffersSummary();
      return jsonResult({
        pending_received: summary.pending_received_count,
        new_received: summary.new_received_count,
        updated_received: summary.updated_received_count,
        pending_sent: summary.pending_sent_count,
        escrow_received: summary.escrow_received_count,
        escrow_sent: summary.escrow_sent_count,
      });
    })
  );

  server.registerTool(
    "get_trade_history",
    {
      title: "Get Trade History",
      description: "Get completed trade history with partner names. Requires API key with trade permissions.",
      inputSchema: {
        max_trades: z
          .number()
          .int()
          .min(1)
          .max(100)
          .optional()
          .default(30)
          .describe("Maximum number of trades to return (default 30, max 100)"),
        include_failed: z
          .boolean()
          .optional()
          .default(false)
          .describe("Include failed/rolled-back trades"),
        include_partner_names: z
          .boolean()
          .optional()
          .default(true)
          .describe("Include partner names (default: true)"),
        offset: offsetSchema,
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    withErrorHandling(async ({ max_trades, include_failed, include_partner_names, offset }) => {
      // GetTradeHistory has no offset param, so fetch a superset (offset + page) and
      // slice locally; bound the upstream fetch to keep responses sane.
      const fetchCount = Math.min(offset + max_trades, 500);
      const history = await steam.getTradeHistory(fetchCount, include_failed, true);

      const fetched = history.trades.length;
      // Slice to the page BEFORE resolving partner names so enrichment only runs
      // for the trades actually returned.
      const pageTrades = history.trades.slice(offset, offset + max_trades);

      const partnerNames = new Map<string, string>();
      if (include_partner_names && pageTrades.length > 0) {
        const steamIds = [...new Set(pageTrades.map((t) => t.steamid_other))];
        const summaries = await steam.getPlayerSummaries(steamIds);
        for (const player of summaries) {
          partnerNames.set(player.steamid, player.personaname);
        }
      }

      const trades = pageTrades.map((trade) => ({
        ...shapeHistoryTrade(trade),
        partner_name: partnerNames.get(trade.steamid_other),
      }));

      return jsonResult({
        total_trades: history.total_trades,
        trade_count: fetched,
        returned: trades.length,
        offset,
        // More remain if there is another page locally or the API reports more upstream.
        has_more: offset + trades.length < fetched || history.more,
        trades,
      });
    })
  );

  server.registerTool(
    "get_trade_offer",
    {
      title: "Get Trade Offer",
      description: "Get details of a specific trade offer by ID. Requires API key with trade permissions.",
      inputSchema: {
        trade_offer_id: z.string().min(1).describe("The trade offer ID to look up"),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    withErrorHandling(async ({ trade_offer_id }) => {
      const result = await steam.getTradeOffer(trade_offer_id);

      if (!result) {
        return {
          content: [{ type: "text", text: "Trade offer not found" }],
        };
      }

      const { offer, descriptions } = result;
      const describeItems = (items: unknown[] | undefined) => describeTradeItems(items, descriptions);
      return jsonResult({
        offer_id: offer.tradeofferid,
        partner_account_id: offer.accountid_other,
        partner_steam_id: accountIdToSteamId(offer.accountid_other),
        message: offer.message || "(no message)",
        state: TRADE_OFFER_STATES[offer.trade_offer_state] || "Unknown",
        items_to_give: describeItems(offer.items_to_give),
        items_to_receive: describeItems(offer.items_to_receive),
        is_our_offer: offer.is_our_offer,
        created: iso(offer.time_created),
        updated: iso(offer.time_updated),
        expires: iso(offer.expiration_time),
      });
    })
  );

  registerStoreTools(server, steam);
  registerWorkshopTools(server, steam, options.defaultSteamId);
  registerTradeMarketTools(server, steam);

  return server;
}
