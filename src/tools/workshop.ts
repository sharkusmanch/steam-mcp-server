import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { SteamClient, WorkshopItem } from "../steam-client.js";
import {
  READ_ONLY_ANNOTATIONS,
  steamIdSchema,
  resolveSteamId,
  limitSchema,
  jsonResult,
  iso,
  withErrorHandling,
} from "../helpers.js";

// QueryFiles query_type values.
const SORT_QUERY_TYPES = {
  relevance: 12,
  trending: 3,
  most_popular: 0,
  newest: 1,
  most_subscribed: 9,
} as const;

const pageSchema = z.number().int().min(1).optional().default(1).describe("Page number (default 1)");

function shapeWorkshopItem(item: WorkshopItem) {
  if (item.result !== 1) return { id: item.publishedfileid, found: false };
  const size = item.file_size === undefined || item.file_size === "" ? NaN : Number(item.file_size);
  return {
    id: item.publishedfileid,
    title: item.title ?? null,
    app_id: item.consumer_appid ?? null,
    creator_steam_id: item.creator ?? null,
    short_description: item.short_description ?? null,
    file_size_bytes: Number.isFinite(size) ? size : null,
    subscriptions: item.subscriptions ?? null,
    favorited: item.favorited ?? null,
    views: item.views ?? null,
    tags: (item.tags ?? []).map((t) => t.tag),
    created: iso(item.time_created),
    updated: iso(item.time_updated),
    vote_score: item.vote_data?.score ?? null,
    url: `https://steamcommunity.com/sharedfiles/filedetails/?id=${item.publishedfileid}`,
  };
}

export function registerWorkshopTools(
  server: McpServer,
  steam: SteamClient,
  defaultSteamId?: string
): void {
  server.registerTool(
    "search_workshop",
    {
      title: "Search Workshop",
      description:
        "Search a game's Steam Workshop for items by text, sorted by relevance, trending, popularity, newest or subscriptions.",
      inputSchema: {
        app_id: z.number().int().positive().describe("Steam app ID of the game"),
        query: z.string().min(1).max(100).optional().describe("Search text (omit to browse)"),
        sort: z
          .enum(["relevance", "trending", "most_popular", "newest", "most_subscribed"])
          .optional()
          .default("relevance")
          .describe("Sort order (relevance without a query falls back to trending)"),
        page: pageSchema,
        limit: limitSchema(10, 50),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    withErrorHandling(async ({ app_id, query, sort, page, limit }) => {
      const queryType = sort === "relevance" && !query ? SORT_QUERY_TYPES.trending : SORT_QUERY_TYPES[sort];
      const { total, items } = await steam.queryWorkshopFiles({
        appId: app_id,
        searchText: query,
        queryType,
        page,
        perPage: limit,
      });
      const shaped = items.map(shapeWorkshopItem);
      return jsonResult({ total, page, returned: shaped.length, items: shaped });
    })
  );

  server.registerTool(
    "get_workshop_items",
    {
      title: "Get Workshop Items",
      description: "Get details for up to 50 Steam Workshop items by published file ID.",
      inputSchema: {
        item_ids: z
          .array(z.string().regex(/^\d+$/, "Must be a numeric published file ID"))
          .min(1)
          .max(50)
          .describe("Workshop published file IDs (1-50)"),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    withErrorHandling(async ({ item_ids }) => {
      const details = await steam.getWorkshopDetails(item_ids);
      const items = details.map(shapeWorkshopItem);
      return jsonResult({ count: items.length, items });
    })
  );

  server.registerTool(
    "get_user_workshop_files",
    {
      title: "Get User Workshop Files",
      description: "List the Workshop items a user has published, optionally for one game.",
      inputSchema: {
        steam_id: steamIdSchema,
        app_id: z.number().int().min(0).optional().describe("Only this game; 0 or omitted = all apps"),
        page: pageSchema,
        limit: limitSchema(10, 50),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    withErrorHandling(async ({ steam_id, app_id, page, limit }) => {
      const id = resolveSteamId(steam_id, defaultSteamId);
      const { total, items } = await steam.getUserWorkshopFiles(id, {
        appId: app_id ?? 0,
        page,
        perPage: limit,
      });
      const shaped = items.map(shapeWorkshopItem);
      return jsonResult({ total, page, returned: shaped.length, items: shaped });
    })
  );
}
