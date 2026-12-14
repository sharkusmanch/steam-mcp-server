import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { SteamClient, StoreItem, FeaturedItem } from "../steam-client.js";
import {
  READ_ONLY_ANNOTATIONS,
  countryCodeSchema,
  languageSchema,
  limitSchema,
  jsonResult,
  iso,
  withErrorHandling,
} from "../helpers.js";

const FEATURED_KEYS = ["specials", "top_sellers", "new_releases", "coming_soon"] as const;

// Steam prices arrive in cents; render as a decimal string like "12.34".
const centsToDecimal = (cents: number | null | undefined): string | null =>
  typeof cents === "number" ? (cents / 100).toFixed(2) : null;

function shapeStoreItem(item: StoreItem, tagNames: Map<number, string>) {
  const option = item.best_purchase_option;
  const review = item.reviews?.summary_filtered;
  return {
    app_id: item.appid,
    name: item.name ?? null,
    short_description: item.basic_info?.short_description ?? null,
    developers: (item.basic_info?.developers ?? []).map((d) => d.name),
    publishers: (item.basic_info?.publishers ?? []).map((p) => p.name),
    release_date: iso(item.release?.steam_release_date),
    coming_soon: item.release?.is_coming_soon ?? false,
    is_free: item.is_free ?? false,
    price: option
      ? {
          final: option.formatted_final_price ?? null,
          original: option.formatted_original_price ?? null,
          discount_percent: option.discount_pct ?? 0,
        }
      : null,
    review: review
      ? {
          label: review.review_score_label,
          percent_positive: review.percent_positive,
          review_count: review.review_count,
        }
      : null,
    tags: (item.tags ?? []).flatMap((t) => {
      const name = tagNames.get(t.tagid);
      return name === undefined ? [] : [name];
    }),
    platforms: {
      windows: !!item.platforms?.windows,
      mac: !!item.platforms?.mac,
      linux: !!item.platforms?.steamos_linux,
      steam_deck_compat_category: item.platforms?.steam_deck_compat_category ?? null,
    },
    store_url: "https://store.steampowered.com/" + (item.store_url_path ?? `app/${item.appid}`),
  };
}

function shapeFeaturedItem(item: FeaturedItem) {
  return {
    app_id: item.id,
    name: item.name,
    discounted: item.discounted ?? false,
    discount_percent: item.discount_percent ?? 0,
    original_price: centsToDecimal(item.original_price),
    final_price: centsToDecimal(item.final_price),
    currency: item.currency ?? null,
    windows_available: !!item.windows_available,
    mac_available: !!item.mac_available,
    linux_available: !!item.linux_available,
  };
}

export function registerStoreTools(server: McpServer, steam: SteamClient): void {
  server.registerTool(
    "get_store_items",
    {
      title: "Get Store Items",
      description:
        "Get store data for up to 50 apps at once: price and discount, review score, release date, tags, developers, platforms. Much smaller than get_game_details full mode.",
      inputSchema: {
        app_ids: z.array(z.number().int().positive()).min(1).max(50).describe("Steam app IDs (1-50)"),
        country_code: countryCodeSchema,
        language: languageSchema,
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    withErrorHandling(async ({ app_ids, country_code, language }) => {
      const [storeItems, tagNames] = await Promise.all([
        steam.getStoreItems(app_ids, country_code, language),
        // Tags are decoration: a failed tag lookup must not fail the whole call.
        steam.getTagNames(language).catch(() => new Map<number, string>()),
      ]);
      const byId = new Map<number, StoreItem>();
      for (const item of storeItems) byId.set(item.id, item);
      const items = app_ids.map((id) => {
        // Steam echoes the requested id as `id` even for unknown apps (appid is 0 there).
        const item = byId.get(id);
        return item && item.success === 1
          ? shapeStoreItem(item, tagNames)
          : { app_id: id, found: false };
      });
      return jsonResult({ count: items.length, items });
    })
  );

  server.registerTool(
    "get_top_games",
    {
      title: "Get Top Games",
      description: "Steam charts: most played games (daily peak) or current concurrent players.",
      inputSchema: {
        chart: z
          .enum(["most_played", "concurrent"])
          .optional()
          .default("most_played")
          .describe("most_played = daily peak ranking; concurrent = players in game right now"),
        limit: limitSchema(25, 100),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    withErrorHandling(async ({ chart, limit }) => {
      const { updated, ranks } =
        chart === "concurrent"
          ? await steam.getGamesByConcurrentPlayers().then((r) => ({ updated: r.last_update, ranks: r.ranks }))
          : await steam.getMostPlayedGames().then((r) => ({ updated: r.rollup_date, ranks: r.ranks }));
      const top = ranks.slice(0, limit);
      const names = top.length > 0 ? await steam.tryGetAppNames(top.map((r) => r.appid)) : new Map<number, string>();
      const games = top.map((r) => ({
        rank: r.rank,
        app_id: r.appid,
        name: names.get(r.appid) ?? null,
        peak_in_game: r.peak_in_game ?? null,
        ...(r.concurrent_in_game !== undefined ? { concurrent_in_game: r.concurrent_in_game } : {}),
        ...(r.last_week_rank !== undefined ? { last_week_rank: r.last_week_rank } : {}),
      }));
      return jsonResult({ chart, updated: iso(updated), returned: games.length, games });
    })
  );

  server.registerTool(
    "get_weekly_top_sellers",
    {
      title: "Get Weekly Top Sellers",
      description: "Steam's weekly top-selling games by revenue, with last week's rank and consecutive weeks on the chart.",
      inputSchema: {
        country_code: countryCodeSchema,
        language: languageSchema,
        limit: limitSchema(25, 100),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    withErrorHandling(async ({ country_code, language, limit }) => {
      const { start_date, ranks } = await steam.getWeeklyTopSellers(country_code, language, limit);
      const games = ranks.slice(0, limit).map((r) => ({
        rank: r.rank,
        app_id: r.appid,
        name: r.item?.name ?? null,
        last_week_rank: r.last_week_rank ?? null,
        consecutive_weeks: r.consecutive_weeks ?? null,
      }));
      return jsonResult({ week_start: iso(start_date), returned: games.length, games });
    })
  );

  server.registerTool(
    "get_featured_store_items",
    {
      title: "Get Featured Store Items",
      description: "Current store specials, top sellers, new releases and coming soon. Results are always in English (no language parameter).",
      inputSchema: {
        category: z.enum(FEATURED_KEYS).optional().describe("Only this category (default all four)"),
        country_code: countryCodeSchema,
        limit: limitSchema(10, 50).describe("Max items per category (default 10, max 50)"),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    withErrorHandling(async ({ category, country_code, limit }) => {
      const data = await steam.getFeaturedCategories(country_code, "english");
      const keys = category ? [category] : FEATURED_KEYS;
      const categories: Record<string, ReturnType<typeof shapeFeaturedItem>[]> = {};
      for (const key of keys) {
        categories[key] = (data[key]?.items ?? []).slice(0, limit).map(shapeFeaturedItem);
      }
      return jsonResult({ categories });
    })
  );
}
