import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { AssetClassInfo, SteamClient, TradeHoldEscrow } from "../steam-client.js";
import {
  READ_ONLY_ANNOTATIONS,
  STEAM_ID_REGEX,
  findDescription,
  iso,
  jsonResult,
  languageSchema,
  shapeHistoryTrade,
  withErrorHandling,
} from "../helpers.js";

const ICON_BASE_URL = "https://community.cloudflare.steamstatic.com/economy/image/";
const SECONDS_PER_DAY = 86400;

const stripHtml = (value: string): string => value.replace(/<[^>]*>/g, "").trim();

const toDays = (seconds: number | undefined): number | null =>
  seconds === undefined ? null : Math.round((seconds / SECONDS_PER_DAY) * 10) / 10;

const flag = (v: string | number | undefined): boolean | null => (v === undefined ? null : Number(v) === 1);

function assetDescriptions(raw: AssetClassInfo["descriptions"]): string[] {
  if (!raw || typeof raw === "string") return [];
  return Object.values(raw)
    .map((d) => stripHtml(d?.value ?? ""))
    .filter((v) => v !== "");
}

function shapeAssetClass(classId: string, info: AssetClassInfo | undefined) {
  // Unknown ids come back as an empty object.
  if (!info || (info.classid === undefined && info.name === undefined)) {
    return { class_id: classId, found: false };
  }
  return {
    class_id: info.classid ?? classId,
    name: info.name ?? null,
    type: info.type ?? null,
    market_hash_name: info.market_hash_name ?? null,
    tradable: flag(info.tradable),
    marketable: flag(info.marketable),
    icon_url: info.icon_url ? `${ICON_BASE_URL}${info.icon_url}` : null,
    descriptions: assetDescriptions(info.descriptions),
  };
}

export function registerTradeMarketTools(server: McpServer, steam: SteamClient): void {
  server.registerTool(
    "get_trade_hold_durations",
    {
      title: "Get Trade Hold Durations",
      description:
        "Get the trade hold (escrow) durations that would apply to a trade with another user. 'My' is the account that owns the Steam API key. Requires API key with trade permissions.",
      inputSchema: {
        steam_id: z
          .string()
          .regex(STEAM_ID_REGEX, "Must be a 17-digit Steam ID")
          .describe("64-bit Steam ID of the trade partner"),
        trade_offer_access_token: z
          .string()
          .optional()
          .describe("Partner's trade offer access token (from their trade URL), if not friends"),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    withErrorHandling(async ({ steam_id, trade_offer_access_token }) => {
      const d = await steam.getTradeHoldDurations(steam_id, trade_offer_access_token);
      const secs = (e: TradeHoldEscrow | undefined) => e?.escrow_end_duration_seconds ?? null;
      return jsonResult({
        my_escrow_days: toDays(secs(d.my_escrow) ?? undefined),
        my_escrow_seconds: secs(d.my_escrow),
        their_escrow_days: toDays(secs(d.their_escrow) ?? undefined),
        their_escrow_seconds: secs(d.their_escrow),
        both_escrow_days: toDays(secs(d.both_escrow) ?? undefined),
        both_escrow_seconds: secs(d.both_escrow),
      });
    })
  );

  server.registerTool(
    "get_trade_status",
    {
      title: "Get Trade Status",
      description:
        "Get the status of a completed trade by trade ID, with the names of the items exchanged. Requires API key with trade permissions.",
      inputSchema: {
        trade_id: z.string().regex(/^\d+$/, "Must be a numeric trade ID").describe("The trade ID to look up"),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    withErrorHandling(async ({ trade_id }) => {
      const { trades, descriptions } = await steam.getTradeStatus(trade_id);
      const trade = trades.find((t) => String(t.tradeid) === trade_id) ?? trades[0];
      if (!trade) return jsonResult({ found: false });
      const names = (assets: typeof trade.assets_given) =>
        (assets ?? []).map(
          (a) => findDescription(a, descriptions)?.name ?? a.classid
        );
      return jsonResult({
        found: true,
        trade: {
          ...shapeHistoryTrade(trade),
          items_given_names: names(trade.assets_given),
          items_received_names: names(trade.assets_received),
        },
      });
    })
  );

  server.registerTool(
    "get_asset_class_info",
    {
      title: "Get Asset Class Info",
      description:
        "Look up item details (name, type, tradability, icon, description) for up to 20 asset class IDs of a game.",
      inputSchema: {
        app_id: z.number().int().positive().describe("Steam app ID of the game"),
        class_ids: z
          .array(z.string().regex(/^\d+$/, "Must be a numeric class ID"))
          .min(1)
          .max(20)
          .describe("Asset class IDs (1-20)"),
        language: languageSchema,
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    withErrorHandling(async ({ app_id, class_ids, language }) => {
      const result = await steam.getAssetClassInfo(app_id, class_ids, language);
      const items = class_ids.map((id) => shapeAssetClass(id, result[id] as AssetClassInfo | undefined));
      return jsonResult({ items });
    })
  );

  server.registerTool(
    "get_market_price",
    {
      title: "Get Market Price",
      description:
        "Get the lowest and median Steam Community Market price and 24h volume for an item. The community market endpoint is heavily rate limited: avoid calling it repeatedly.",
      inputSchema: {
        app_id: z.number().int().positive().describe("Steam app ID of the game"),
        market_hash_name: z.string().min(1).max(200).describe("Exact market hash name of the item"),
        currency: z
          .number()
          .int()
          .min(1)
          .max(47)
          .optional()
          .default(1)
          .describe("Steam currency ID (default 1 = USD)"),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    withErrorHandling(async ({ app_id, market_hash_name, currency }) => {
      const data = await steam.getMarketPriceOverview(app_id, market_hash_name, currency);
      if (!data.success) {
        return { content: [{ type: "text", text: "No market listing found" }] };
      }
      const volume = data.volume === undefined ? NaN : Number(String(data.volume).replace(/,/g, ""));
      return jsonResult({
        app_id,
        market_hash_name,
        lowest_price: data.lowest_price ?? null,
        median_price: data.median_price ?? null,
        volume: Number.isFinite(volume) ? volume : null,
      });
    })
  );

  server.registerTool(
    "get_cs2_server_status",
    {
      title: "Get CS2 Server Status",
      description:
        "Get the current Counter-Strike 2 game server status: Steam services, matchmaking and datacenter capacity/load.",
      inputSchema: {},
      annotations: READ_ONLY_ANNOTATIONS,
    },
    withErrorHandling(async () => {
      const s = await steam.getCS2ServerStatus();
      return jsonResult({
        updated: iso(s.app?.timestamp),
        services: s.services ?? null,
        matchmaking: s.matchmaking ?? null,
        datacenters: s.datacenters ?? null,
      });
    })
  );
}
