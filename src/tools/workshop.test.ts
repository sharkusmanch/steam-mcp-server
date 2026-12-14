import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { connectTestClient } from "../test-helpers.js";

const fixture = (name: string) =>
  JSON.parse(readFileSync(new URL(`../fixtures/${name}.json`, import.meta.url), "utf8")).response;
const query = fixture("workshop-query-files");
const details = fixture("workshop-get-details");
const userFiles = fixture("workshop-get-user-files");

describe("workshop tools", () => {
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

  describe("search_workshop", () => {
    it("shapes items and reports paging", async () => {
      const queryWorkshopFiles = vi.fn(async () => ({
        total: query.total,
        items: query.publishedfiledetails,
      }));
      const t = await connect({ queryWorkshopFiles });
      const r = await t.callTool("search_workshop", { app_id: 440, query: "hat", page: 2 });
      expect(r.isError).toBe(false);
      expect(queryWorkshopFiles).toHaveBeenCalledWith({
        appId: 440,
        searchText: "hat",
        queryType: 12,
        page: 2,
        perPage: 10,
      });
      expect(r.json).toMatchObject({ total: 3183, page: 2, returned: query.publishedfiledetails.length });
      expect(r.json.items[0]).toEqual({
        id: "642446800",
        title: "The Hat Factory",
        app_id: 440,
        creator_steam_id: "76561197960465342",
        short_description: query.publishedfiledetails[0].short_description,
        file_size_bytes: 83728076,
        subscriptions: 21549,
        favorited: 1786,
        views: 104643,
        tags: ["Payload", "Summer"],
        created: "2016-03-10T21:57:02.000Z",
        updated: "2023-05-02T05:10:43.000Z",
        vote_score: null,
        url: "https://steamcommunity.com/sharedfiles/filedetails/?id=642446800",
      });
    });

    it.each([
      ["relevance", "x", 12],
      ["relevance", undefined, 3],
      ["trending", "x", 3],
      ["most_popular", "x", 0],
      ["newest", "x", 1],
      ["most_subscribed", "x", 9],
    ])("maps sort %s (query %s) to query_type %i", async (sort, q, queryType) => {
      const queryWorkshopFiles = vi.fn(async (_opts: unknown) => ({ total: 0, items: [] }));
      const t = await connect({ queryWorkshopFiles });
      const r = await t.callTool("search_workshop", { app_id: 440, sort, ...(q ? { query: q } : {}) });
      expect(r.isError).toBe(false);
      expect(queryWorkshopFiles.mock.calls[0][0]).toMatchObject({ queryType });
    });

    it("defaults to relevance sort and reads the vote score", async () => {
      const item = { ...query.publishedfiledetails[0], vote_data: { score: 0.93 } };
      const queryWorkshopFiles = vi.fn(async (_opts: unknown) => ({ total: 1, items: [item] }));
      const t = await connect({ queryWorkshopFiles });
      const r = await t.callTool("search_workshop", { app_id: 440, query: "hat" });
      expect(queryWorkshopFiles.mock.calls[0][0]).toMatchObject({ queryType: 12, page: 1, perPage: 10 });
      expect(r.json.items[0].vote_score).toBe(0.93);
    });

    it("rejects an invalid app id", async () => {
      const t = await connect({ queryWorkshopFiles: vi.fn() });
      const r = await t.callTool("search_workshop", { app_id: 0 });
      expect(r.isError).toBe(true);
    });
  });

  describe("get_workshop_items", () => {
    it("shapes found items and flags not-found ones", async () => {
      const getWorkshopDetails = vi.fn(async () => details.publishedfiledetails);
      const t = await connect({ getWorkshopDetails });
      const r = await t.callTool("get_workshop_items", { item_ids: ["606778917", "1"] });
      expect(r.isError).toBe(false);
      expect(getWorkshopDetails).toHaveBeenCalledWith(["606778917", "1"]);
      expect(r.json.count).toBe(2);
      expect(r.json.items[0]).toMatchObject({
        id: "606778917",
        title: "tr_walkway_rc2",
        file_size_bytes: 5851639,
        subscriptions: 263412,
        created: "2016-01-23T15:26:00.000Z",
      });
      expect(r.json.items[1]).toEqual({ id: "1", found: false });
    });

    it("never emits a 1970 timestamp or NaN size for missing fields", async () => {
      const getWorkshopDetails = vi.fn(async () => [{ result: 1, publishedfileid: "5" }]);
      const t = await connect({ getWorkshopDetails });
      const r = await t.callTool("get_workshop_items", { item_ids: ["5"] });
      expect(r.json.items[0]).toMatchObject({
        id: "5",
        title: null,
        file_size_bytes: null,
        subscriptions: null,
        tags: [],
        created: null,
        updated: null,
        vote_score: null,
      });
    });

    it("rejects non-numeric ids", async () => {
      const t = await connect({ getWorkshopDetails: vi.fn() });
      const r = await t.callTool("get_workshop_items", { item_ids: ["abc"] });
      expect(r.isError).toBe(true);
    });
  });

  describe("get_user_workshop_files", () => {
    it("sends appid 0 when app_id is omitted and shapes items", async () => {
      const getUserWorkshopFiles = vi.fn(async () => ({
        total: userFiles.total,
        items: userFiles.publishedfiledetails,
      }));
      const t = await connect({ getUserWorkshopFiles });
      const r = await t.callTool("get_user_workshop_files", { steam_id: "76561198104867238" });
      expect(r.isError).toBe(false);
      expect(getUserWorkshopFiles).toHaveBeenCalledWith("76561198104867238", {
        appId: 0,
        page: 1,
        perPage: 10,
      });
      expect(r.json).toMatchObject({ total: 1, page: 1, returned: 1 });
      expect(r.json.items[0]).toMatchObject({
        id: "692085031",
        title: "GABEN EXPLOITS",
        app_id: 765,
        tags: ["Horror"],
        subscriptions: null,
        views: null,
      });
    });

    it("accepts app_id 0 as all apps", async () => {
      const getUserWorkshopFiles = vi.fn(async () => ({ total: 0, items: [] }));
      const t = await connect({ getUserWorkshopFiles });
      const r = await t.callTool("get_user_workshop_files", { steam_id: "76561198104867238", app_id: 0 });
      expect(r.isError).toBe(false);
      expect(getUserWorkshopFiles).toHaveBeenCalledWith("76561198104867238", { appId: 0, page: 1, perPage: 10 });
    });

    it("passes app_id and falls back to the default Steam ID", async () => {
      const getUserWorkshopFiles = vi.fn(async () => ({ total: 0, items: [] }));
      const t = await connect({ getUserWorkshopFiles });
      await t.callTool("get_user_workshop_files", { app_id: 440, page: 3, limit: 5 });
      expect(getUserWorkshopFiles).toHaveBeenCalledWith("76561197960287930", {
        appId: 440,
        page: 3,
        perPage: 5,
      });
    });
  });
});
