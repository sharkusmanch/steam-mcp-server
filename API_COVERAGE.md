# Steam API Coverage

This document lists the Steam endpoints this MCP server calls, the tool that uses each, and the
endpoints that are deliberately not implemented. All 46 tools are read-only.

## How this was verified

Each claim below was checked in December 2026 against `ISteamWebAPIUtil/GetSupportedAPIList`
for a normal (non-publisher) Web API key, plus live calls to the endpoints in question
(last run 2026-12-13). Steam changes these services without notice, so treat the "not
implemented" results as a snapshot.

## Implemented: Steam Web API (`api.steampowered.com`)

### ISteamUser
| Method | Tool | Notes |
|--------|------|-------|
| GetPlayerSummaries | `get_player_summary`, `get_friends_list` (names), `get_trade_offers` and `get_trade_history` (partner names) | Profile info, avatar, status |
| GetFriendList | `get_friends_list` | Friends with relationship info |
| ResolveVanityURL | `resolve_vanity_url` | Convert vanity URL to Steam ID |
| GetPlayerBans | `get_player_bans` | VAC/game/trade bans |
| GetUserGroupList | `get_user_groups` | Steam groups membership |

### IPlayerService
| Method | Tool | Notes |
|--------|------|-------|
| GetOwnedGames | `get_owned_games`, `get_perfect_games`, `get_achievement_summary` | Paged (100 by default); `app_ids` ownership check |
| GetRecentlyPlayedGames | `get_recently_played`, `get_perfect_games`, `get_achievement_summary` | Last 2 weeks |
| GetSteamLevel | `get_steam_level` | Account level |
| GetBadges | `get_badges` | Badges, XP, level progression |
| GetCommunityBadgeProgress | `get_badge_progress` | Trading card progress |
| IsPlayingSharedGame | `is_playing_shared_game` | Family Sharing detection |

### ISteamUserStats
| Method | Tool | Notes |
|--------|------|-------|
| GetPlayerAchievements | `get_achievements`, `get_perfect_games`, `get_achievement_summary` | Player achievements (`language` supported) |
| GetUserStatsForGame | `get_game_stats` | Player statistics |
| GetGlobalAchievementPercentagesForApp | `get_global_achievement_percentages` | Global unlock rates |
| GetNumberOfCurrentPlayers | `get_player_count` | Live player count |
| GetSchemaForGame | `get_game_schema` | Achievement/stat definitions (`language` supported) |
| GetGlobalStatsForGame | `get_global_game_stats` | Global aggregated stats (`start_date`/`end_date` supported) |

### ISteamNews
| Method | Tool | Notes |
|--------|------|-------|
| GetNewsForApp | `get_game_news` | News and patch notes |

### ISteamApps
| Method | Tool | Notes |
|--------|------|-------|
| GetServersAtAddress | `get_servers_at_address` | Game servers at IP |
| UpToDateCheck | `check_app_update` | Version update check |

### IEconItems (game-specific)
| Method | Tool | Notes |
|--------|------|-------|
| IEconItems_440/GetPlayerItems | `get_tf2_inventory` | Team Fortress 2 |
| IEconItems_730/GetPlayerItems | `get_csgo_inventory` | CS2/CSGO |
| IEconItems_570/GetPlayerItems | `get_dota2_inventory` | Dota 2 |

### IWishlistService
| Method | Tool | Notes |
|--------|------|-------|
| GetWishlist | `get_wishlist` | User's wishlist with priorities |
| GetWishlistItemCount | `get_wishlist_item_count` | Number of wishlists for app |

### IEconService
| Method | Tool | Notes |
|--------|------|-------|
| GetTradeOffers | `get_trade_offers` | Active trade offers |
| GetTradeOffer | `get_trade_offer` | Single trade offer details |
| GetTradeOffersSummary | `get_trade_offers_summary` | Pending trade counts |
| GetTradeHistory | `get_trade_history` | Completed trade history |
| GetTradeStatus | `get_trade_status` | Status of one completed trade, with item names |
| GetTradeHoldDurations | `get_trade_hold_durations` | Escrow days that would apply to a trade with a user |

### ISteamEconomy
| Method | Tool | Notes |
|--------|------|-------|
| GetAssetClassInfo | `get_asset_class_info` | Item details by class ID; works with a normal key |

### ICSGOServers_730
| Method | Tool | Notes |
|--------|------|-------|
| GetGameServersStatus | `get_cs2_server_status` | CS2 matchmaking and datacenter status |

### IStoreBrowseService / IStoreService / charts
| Method | Tool | Notes |
|--------|------|-------|
| IStoreBrowseService/GetItems | `get_store_items` | Price, reviews, release, tags, platforms for up to 50 apps |
| IStoreService/GetTagList | `get_store_items` | Internal: tag id to name map, cached per language |
| ISteamChartsService/GetMostPlayedGames | `get_top_games` (`most_played`) | Daily peak chart |
| ISteamChartsService/GetGamesByConcurrentPlayers | `get_top_games` (`concurrent`) | Current concurrent players |
| IStoreTopSellersService/GetWeeklyTopSellers | `get_weekly_top_sellers` | Weekly top sellers by revenue |

### IPublishedFileService (Workshop)
| Method | Tool | Notes |
|--------|------|-------|
| QueryFiles | `search_workshop` | Works with a normal key |
| GetDetails | `get_workshop_items` | Works with a normal key |
| GetUserFiles | `get_user_workshop_files` | Works with a normal key |

### ICommunityService (internal only)
| Method | Used by | Notes |
|--------|---------|-------|
| GetApps | app-name lookups for `get_top_games`, `get_badges` and `get_wishlist` | Works, but is not listed by `GetSupportedAPIList`. No tool exposes it directly |

## Implemented: store and community endpoints (not Web API)

These endpoints are not part of the key-authenticated Web API. Some are unofficial and may
change.

| Endpoint | Tool | Notes |
|----------|------|-------|
| `store.steampowered.com/api/storesearch` | `search_apps` | Relevance-ranked storefront search (takes `country_code`, `language`). Not ISteamApps |
| `store.steampowered.com/api/appdetails` | `get_game_details` | `detail_level` `summary` (default) or `full` raw payload; `country_code`, `language` |
| `store.steampowered.com/api/featuredcategories` | `get_featured_store_items` | Specials, top sellers, new releases, coming soon. Always English (no language parameter) |
| `steamcommunity.com/inventory/{steamid}/{appid}/{contextid}` | `get_inventory` | Public inventory for any game |
| `steamcommunity.com/market/priceoverview` | `get_market_price` | Lowest/median price and 24h volume. Heavily rate limited: HTTP 429 was seen in testing |

---

## Not implemented

| Endpoint | Reason |
|----------|--------|
| IStoreService/GetAppList | The full app catalogue (appid, name, last_modified, price_change_number), not featured or sale items. Not needed: `search_apps` and `get_store_items` cover lookups |
| IEconMarketService/GetPopular | HTTP 403 with a normal key |
| ISteamEconomy/GetAssetPrices | Publisher-only |
| IDOTA2Match_570/GetMatchDetails | HTTP 500 (broken upstream), so Dota 2 match tools are omitted |

### Requires a user login token (not an API key)

These return HTTP 401 when called with an API key.

| Interface | Method |
|-----------|--------|
| IFamilyGroupsService | * |
| IStoreService | GetRecommendedTagsForUser |

### Requires publisher or special access

| Interface | Method | Notes |
|-----------|--------|-------|
| IEconService | GetInventoryItemsWithDescriptions | Publisher key required |
| ICheatReportingService | * | Anti-cheat |
| IGameNotificationsService | * | Push notifications |
| ISteamLeaderboards | * | Leaderboard management |
| ISteamMicroTxn | * | In-app purchases |
| IWorkshopService | * | Workshop admin |

### Other game-specific APIs not covered

Dota 2 (`IDOTA2Fantasy_570`, `IEconDOTA2_570`, other `IDOTA2Match_570` methods), CS2
(`ICSGOPlayers_730`), and Team Fortress 2 (`ITFItems_440`, `ITFPromos_440`) are not implemented.
