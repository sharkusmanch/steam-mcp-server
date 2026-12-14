import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { connectTestClient } from "../test-helpers.js";

const fixture = (name: string) =>
  JSON.parse(readFileSync(new URL(`../fixtures/${name}.json`, import.meta.url), "utf8")).response;
const featured = JSON.parse(
  readFileSync(new URL("../fixtures/store-featured-categories.json", import.meta.url), "utf8")
);

const storeItems = fixture("store-browse-get-items").store_items;
const tags = new Map<number, string>(
  fixture("store-get-tag-list").tags.map((t: { tagid: number; name: string }) => [t.tagid, t.name])
);

describe("store and chart tools", () => {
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

  describe("get_store_items", () => {
    it("shapes found items and flags unknown ids", async () => {
      const getStoreItems = vi.fn(async () => storeItems);
      const getTagNames = vi.fn(async () => tags);
      const t = await connect({ getStoreItems, getTagNames });
      const r = await t.callTool("get_store_items", { app_ids: [1245620, 1, 440] });
      expect(r.isError).toBe(false);
      expect(getStoreItems).toHaveBeenCalledWith([1245620, 1, 440], "US", "english");
      expect(r.json.count).toBe(3);
      const [elden, missing, tf2] = r.json.items;
      expect(elden).toMatchObject({
        app_id: 1245620,
        name: "ELDEN RING",
        developers: ["FromSoftware, Inc."],
        publishers: ["FromSoftware, Inc.", "Bandai Namco Entertainment"],
        release_date: "2022-02-24T23:07:58.000Z",
        coming_soon: false,
        is_free: false,
        price: { final: "$59.99", original: null, discount_percent: 0 },
        review: { label: "Very Positive", percent_positive: 93, review_count: 843145 },
        platforms: { windows: true, mac: false, linux: false, steam_deck_compat_category: 3 },
        store_url: "https://store.steampowered.com/app/1245620/ELDEN_RING",
      });
      expect(elden.tags.slice(0, 3)).toEqual(["Souls-like", "Open World", "Dark Fantasy"]);
      expect(missing).toEqual({ app_id: 1, found: false });
      expect(tf2.app_id).toBe(440);
    });

    it("reports discount fields for a discounted purchase option", async () => {
      const base = storeItems[0];
      const discounted = {
        ...base,
        best_purchase_option: {
          ...base.best_purchase_option,
          formatted_final_price: "$29.99",
          formatted_original_price: "$59.99",
          discount_pct: 50,
        },
      };
      const t = await connect({
        getStoreItems: async () => [discounted],
        getTagNames: async () => tags,
      });
      const r = await t.callTool("get_store_items", { app_ids: [1245620] });
      expect(r.json.items[0].price).toEqual({ final: "$29.99", original: "$59.99", discount_percent: 50 });
    });

    it("skips unknown tag ids and tolerates missing review and price", async () => {
      const bare = { id: 5, appid: 5, success: 1, name: "Bare", tags: [{ tagid: 122 }, { tagid: 999999 }] };
      const t = await connect({ getStoreItems: async () => [bare], getTagNames: async () => tags });
      const r = await t.callTool("get_store_items", { app_ids: [5] });
      expect(r.json.items[0]).toMatchObject({ tags: ["RPG"], price: null, review: null, release_date: null });
    });

    it("passes country and language, and validates app_ids", async () => {
      const getStoreItems = vi.fn(async () => []);
      const getTagNames = vi.fn(async () => tags);
      const t = await connect({ getStoreItems, getTagNames });
      await t.callTool("get_store_items", { app_ids: [10], country_code: "de", language: "german" });
      expect(getStoreItems).toHaveBeenCalledWith([10], "de", "german");
      expect(getTagNames).toHaveBeenCalledWith("german");
      expect((await t.callTool("get_store_items", { app_ids: [] })).isError).toBe(true);
      expect(
        (await t.callTool("get_store_items", { app_ids: Array.from({ length: 51 }, (_, i) => i + 1) })).isError
      ).toBe(true);
    });

    it("surfaces client errors as isError", async () => {
      const t = await connect({
        getStoreItems: async () => {
          throw new Error("boom");
        },
        getTagNames: async () => tags,
      });
      expect((await t.callTool("get_store_items", { app_ids: [1] })).isError).toBe(true);
    });
  });

  describe("get_top_games", () => {
    const getMostPlayedGames = vi.fn(async () => fixture("charts-most-played"));
    const getGamesByConcurrentPlayers = vi.fn(async () => fixture("charts-concurrent"));
    const tryGetAppNames = vi.fn(async (ids: number[]) => new Map(ids.map((id) => [id, `App ${id}`])));
    const fake = { getMostPlayedGames, getGamesByConcurrentPlayers, tryGetAppNames };

    it("defaults to most played", async () => {
      const t = await connect(fake);
      const r = await t.callTool("get_top_games");
      expect(r.json).toMatchObject({
        chart: "most_played",
        updated: new Date(1797033600 * 1000).toISOString(),
        returned: 5,
      });
      expect(r.json.games[0]).toEqual({
        rank: 1,
        app_id: 730,
        name: "App 730",
        peak_in_game: 1357366,
        last_week_rank: 1,
      });
    });

    it("switches to the concurrent chart", async () => {
      const t = await connect(fake);
      const r = await t.callTool("get_top_games", { chart: "concurrent" });
      expect(r.json.chart).toBe("concurrent");
      expect(r.json.updated).toBe(new Date(1797207099 * 1000).toISOString());
      expect(r.json.games[0]).toMatchObject({ app_id: 730, concurrent_in_game: 569290, peak_in_game: 1314847 });
      expect(r.json.games[0]).not.toHaveProperty("last_week_rank");
    });

    it("returns null names when the name lookup yields nothing", async () => {
      const t = await connect({ ...fake, tryGetAppNames: async () => new Map() });
      const r = await t.callTool("get_top_games", { limit: 2 });
      expect(r.isError).toBe(false);
      expect(r.json.games.map((g: { name: string | null }) => g.name)).toEqual([null, null]);
    });

    it("applies the limit and only resolves names for returned rows", async () => {
      tryGetAppNames.mockClear();
      const t = await connect(fake);
      const r = await t.callTool("get_top_games", { limit: 2 });
      expect(r.json.returned).toBe(2);
      expect(tryGetAppNames).toHaveBeenCalledWith([730, 578080]);
      expect((await t.callTool("get_top_games", { limit: 101 })).isError).toBe(true);
    });
  });

  describe("get_weekly_top_sellers", () => {
    it("returns ranked games and passes limit as page_count", async () => {
      const getWeeklyTopSellers = vi.fn(async () => fixture("store-weekly-top-sellers"));
      const t = await connect({ getWeeklyTopSellers });
      const r = await t.callTool("get_weekly_top_sellers", { limit: 2, country_code: "gb" });
      expect(getWeeklyTopSellers).toHaveBeenCalledWith("gb", "english", 2);
      expect(r.json.week_start).toBe(new Date(1796083200 * 1000).toISOString());
      expect(r.json.returned).toBe(2);
      expect(r.json.games[0]).toEqual({
        rank: 1,
        app_id: 2272360,
        name: "Warhammer 40,000: Dawn of War IV",
        last_week_rank: 2,
        consecutive_weeks: 4,
      });
    });
  });

  describe("output stability", () => {
    it("get_store_items still succeeds with empty tags when the tag fetch fails", async () => {
      const t = await connect({
        getStoreItems: async () => storeItems,
        getTagNames: async () => {
          throw new Error("tags down");
        },
      });
      const r = await t.callTool("get_store_items", { app_ids: [1245620, 440] });
      expect(r.isError).toBe(false);
      expect(r.json.items.map((i: { tags: string[] }) => i.tags)).toEqual([[], []]);
    });

    it("returns null release_date when Steam gives none or 0", async () => {
      const noDate = { id: 6, appid: 6, success: 1, release: { steam_release_date: 0 } };
      const t = await connect({ getStoreItems: async () => [noDate], getTagNames: async () => tags });
      const r = await t.callTool("get_store_items", { app_ids: [6] });
      expect(r.json.items[0]).toMatchObject({ release_date: null, short_description: null });
      expect(r.json.items[0].price).toBeNull();
    });

    it("returns null updated when the chart has no timestamp", async () => {
      const t = await connect({
        getMostPlayedGames: async () => ({ ranks: [] }),
        tryGetAppNames: async () => new Map(),
      });
      const r = await t.callTool("get_top_games");
      expect(r.json).toMatchObject({ updated: null, returned: 0 });
    });

    it("keeps weekly rows stable without last_week_rank or start_date", async () => {
      const t = await connect({
        getWeeklyTopSellers: async () => ({ ranks: [{ rank: 1, appid: 9, item: { name: "Nine" } }] }),
      });
      const r = await t.callTool("get_weekly_top_sellers");
      expect(r.json.week_start).toBeNull();
      expect(r.json.games[0]).toEqual({
        rank: 1, app_id: 9, name: "Nine", last_week_rank: null, consecutive_weeks: null,
      });
    });
  });

  describe("get_featured_store_items", () => {
    const getFeaturedCategories = vi.fn(async () => featured);

    it("returns all four categories with prices from cents", async () => {
      const t = await connect({ getFeaturedCategories });
      const r = await t.callTool("get_featured_store_items");
      expect(getFeaturedCategories).toHaveBeenCalledWith("US", "english");
      expect(Object.keys(r.json.categories).sort()).toEqual(
        ["coming_soon", "new_releases", "specials", "top_sellers"]
      );
      expect(r.json.categories.specials[0]).toEqual({
        app_id: 5275590,
        name: "Dirt Town",
        discounted: true,
        discount_percent: 20,
        original_price: "24.99",
        final_price: "19.99",
        currency: "USD",
        windows_available: true,
        mac_available: true,
        linux_available: false,
      });
      expect(r.json.categories.coming_soon[0].original_price).toBeNull();
    });

    it("limits per category and can select one category", async () => {
      const t = await connect({ getFeaturedCategories });
      const r = await t.callTool("get_featured_store_items", { category: "specials", limit: 1 });
      expect(Object.keys(r.json.categories)).toEqual(["specials"]);
      expect(r.json.categories.specials).toHaveLength(1);
    });
  });
});
