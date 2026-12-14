import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { connectTestClient } from "../test-helpers.js";
import { RateLimitError } from "../steam-client.js";

const fixture = (name: string) =>
  JSON.parse(readFileSync(new URL(`../fixtures/${name}.json`, import.meta.url), "utf8"));

describe("trade and market tools", () => {
  let close: (() => Promise<void>) | undefined;
  afterEach(async () => {
    await close?.();
    close = undefined;
  });
  async function connect(fake: Parameters<typeof connectTestClient>[0]) {
    const t = await connectTestClient(fake);
    close = t.close;
    return t;
  }

  describe("get_trade_hold_durations", () => {
    it("converts seconds to days and nulls absent sides", async () => {
      const getTradeHoldDurations = vi.fn(async () => ({
        my_escrow: { escrow_end_duration_seconds: 0 },
        their_escrow: { escrow_end_duration_seconds: 1296000 },
      }));
      const t = await connect({ getTradeHoldDurations });
      const r = await t.callTool("get_trade_hold_durations", {
        steam_id: "76561198000000001",
        trade_offer_access_token: "tok",
      });
      expect(getTradeHoldDurations).toHaveBeenCalledWith("76561198000000001", "tok");
      expect(r.json).toEqual({
        my_escrow_days: 0,
        my_escrow_seconds: 0,
        their_escrow_days: 15,
        their_escrow_seconds: 1296000,
        both_escrow_days: null,
        both_escrow_seconds: null,
      });
    });

    it("adds a note when Steam returns no data", async () => {
      const t = await connect({ getTradeHoldDurations: vi.fn(async () => ({})) });
      const r = await t.callTool("get_trade_hold_durations", { steam_id: "76561198000000001" });
      expect(r.json).toMatchObject({
        my_escrow_days: null,
        their_escrow_seconds: null,
        note: "Steam returned no trade-hold data. The API key's account may not be able to trade, or the target cannot receive trades.",
      });
    });

    it("requires steam_id (no env default)", async () => {
      const t = await connect({ getTradeHoldDurations: vi.fn() });
      expect((await t.callTool("get_trade_hold_durations", {})).isError).toBe(true);
    });
  });

  describe("get_trade_status", () => {
    const trade = {
      tradeid: "4711",
      steamid_other: "76561198000000001",
      time_init: 1700000000,
      status: 3,
      assets_given: [{ classid: "10", instanceid: "1" }, { classid: "99", instanceid: "0" }],
      assets_received: [{ classid: "20", instanceid: "0" }],
    };
    const descriptions = [
      { classid: "10", instanceid: "1", name: "Exact Hat" },
      { classid: "10", instanceid: "2", name: "Other Hat" },
      { classid: "20", instanceid: "5", name: "Fallback Key" },
    ];

    it("shapes the trade with item names and a classid fallback", async () => {
      const getTradeStatus = vi.fn(async () => ({ trades: [trade], descriptions }));
      const t = await connect({ getTradeStatus });
      const r = await t.callTool("get_trade_status", { trade_id: "4711" });
      expect(getTradeStatus).toHaveBeenCalledWith("4711");
      expect(r.json).toEqual({
        found: true,
        trade: {
          trade_id: "4711",
          partner_steam_id: "76561198000000001",
          time: "2023-11-14T22:13:20.000Z",
          status: 3,
          items_given: 2,
          items_received: 1,
          items_given_names: ["Exact Hat", null],
          items_received_names: ["Fallback Key"],
        },
      });
    });

    it("reports found: false and validates the id", async () => {
      const t = await connect({ getTradeStatus: vi.fn(async () => ({ trades: [], descriptions: [] })) });
      expect((await t.callTool("get_trade_status", { trade_id: "1" })).json).toEqual({ found: false });
      expect((await t.callTool("get_trade_status", { trade_id: "abc" })).isError).toBe(true);
    });

    it("reports found: false when Steam returns only other trades", async () => {
      const t = await connect({
        getTradeStatus: vi.fn(async () => ({ trades: [{ ...trade, tradeid: "111" }], descriptions: [] })),
      });
      expect((await t.callTool("get_trade_status", { trade_id: "999" })).json).toEqual({ found: false });
    });

    it("returns a null time for a zero timestamp", async () => {
      const t = await connect({
        getTradeStatus: vi.fn(async () => ({ trades: [{ ...trade, time_init: 0 }], descriptions: [] })),
      });
      expect((await t.callTool("get_trade_status", { trade_id: "4711" })).json.trade.time).toBeNull();
    });
  });

  describe("get_asset_class_info", () => {
    it("shapes known classes and flags unknown ones", async () => {
      const { success: _s, ...result } = fixture("economy-asset-class-info").result;
      const getAssetClassInfo = vi.fn(async () => result);
      const t = await connect({ getAssetClassInfo });
      const r = await t.callTool("get_asset_class_info", { app_id: 440, class_ids: ["2675", "999999999"] });
      expect(getAssetClassInfo).toHaveBeenCalledWith(440, ["2675", "999999999"], "english");
      expect(r.json.items).toEqual([
        {
          class_id: "2675",
          name: "Scrap Metal",
          type: "Level 1 Craft Item",
          market_hash_name: "Scrap Metal",
          tradable: true,
          marketable: false,
          icon_url: `https://community.cloudflare.steamstatic.com/economy/image/${result["2675"].icon_url}`,
          descriptions: [],
        },
        { class_id: "999999999", found: false },
      ]);
    });

    it("strips HTML from object-keyed descriptions", async () => {
      const t = await connect({
        getAssetClassInfo: vi.fn(async () => ({
          "1": {
            classid: "1",
            name: "X",
            descriptions: {
              "0": { type: "html", value: "<b>Bold</b> text" },
              "1": { value: "<br>" },
              "2": { value: "Fish &amp; Chips &quot;x&quot; it&#39;s&nbsp;ok &lt;3" },
            },
          },
        })),
      });
      const r = await t.callTool("get_asset_class_info", { app_id: 730, class_ids: ["1"] });
      expect(r.json.items[0].descriptions).toEqual(["Bold text", `Fish & Chips "x" it's ok <3`]);
    });

    it("rejects empty and non-numeric class ids", async () => {
      const t = await connect({ getAssetClassInfo: vi.fn() });
      expect((await t.callTool("get_asset_class_info", { app_id: 440, class_ids: [] })).isError).toBe(true);
      expect((await t.callTool("get_asset_class_info", { app_id: 440, class_ids: ["x"] })).isError).toBe(true);
    });
  });

  describe("get_market_price", () => {
    it("shapes the price overview with a numeric volume", async () => {
      const getMarketPriceOverview = vi.fn(async () => fixture("market-price-overview"));
      const t = await connect({ getMarketPriceOverview });
      const r = await t.callTool("get_market_price", { app_id: 730, market_hash_name: "Dreams & Nightmares Case" });
      expect(getMarketPriceOverview).toHaveBeenCalledWith(730, "Dreams & Nightmares Case", 1);
      expect(r.json).toEqual({
        app_id: 730,
        market_hash_name: "Dreams & Nightmares Case",
        lowest_price: "$28.08",
        median_price: "$28.51",
        volume: 82,
      });
    });

    it("parses comma volumes and nulls missing fields", async () => {
      const t = await connect({
        getMarketPriceOverview: vi.fn(async () => ({ success: true, volume: "1,234" })),
      });
      const r = await t.callTool("get_market_price", { app_id: 730, market_hash_name: "x", currency: 3 });
      expect(r.json).toMatchObject({ lowest_price: null, median_price: null, volume: 1234 });
    });

    it("reports a missing listing as plain text", async () => {
      const t = await connect({ getMarketPriceOverview: vi.fn(async () => ({ success: false })) });
      const r = await t.callTool("get_market_price", { app_id: 730, market_hash_name: "nope" });
      expect(r).toMatchObject({ isError: false, text: "No market listing found" });
    });

    it("treats success with no price fields as no listing", async () => {
      const t = await connect({ getMarketPriceOverview: vi.fn(async () => ({ success: true })) });
      const r = await t.callTool("get_market_price", { app_id: 730, market_hash_name: "nope" });
      expect(r).toMatchObject({ isError: false, text: "No market listing found" });
    });

    it("surfaces a rate limit as an error", async () => {
      const t = await connect({
        getMarketPriceOverview: vi.fn(async () => {
          throw new RateLimitError();
        }),
      });
      const r = await t.callTool("get_market_price", { app_id: 730, market_hash_name: "x" });
      expect(r.isError).toBe(true);
      expect(r.text).toMatch(/Rate limited by Steam/);
    });

    it("validates currency range", async () => {
      const t = await connect({ getMarketPriceOverview: vi.fn() });
      expect((await t.callTool("get_market_price", { app_id: 730, market_hash_name: "x", currency: 48 })).isError).toBe(true);
    });
  });

  describe("get_cs2_server_status", () => {
    it("shapes the status with an ISO update time", async () => {
      const result = fixture("cs2-game-servers-status").result;
      const t = await connect({ getCS2ServerStatus: vi.fn(async () => result) });
      const r = await t.callTool("get_cs2_server_status");
      expect(r.json).toEqual({
        updated: new Date(result.app.timestamp * 1000).toISOString(),
        services: result.services,
        matchmaking: result.matchmaking,
        datacenters: result.datacenters,
      });
    });

    it("returns null updated when the timestamp is missing", async () => {
      const t = await connect({ getCS2ServerStatus: vi.fn(async () => ({})) });
      expect((await t.callTool("get_cs2_server_status")).json.updated).toBeNull();
    });
  });
});
