"use strict";

const FUNCTION_CODEBASE_MANIFEST = Object.freeze({
  collection: Object.freeze([
    "scheduledMaintenanceDispatcher",
    "getUsCollectionStatus",
    "refreshStockUniverse",
    "refreshDartCorpCodeMap",
    "restoreKospi200Universe",
    "seedCurrentKospi200Backfill",
    "backfillHistoricalPrices",
    "capturePointInTimeSnapshots",
    "materializeKospi200Memberships",
    "backfillDartPointInTimeSnapshots",
    "processKospi200DataBackfill",
    "syncOfficialKospi200Lifecycles",
  ]),
  market: Object.freeze([
    "getMarketIndicators",
    "getMarketIndicatorHistory",
    "getEconomicDashboard",
  ]),
  screener: Object.freeze([
    "searchStocks",
    "searchStockByName",
    "getScreenerMetadata",
    "getStockTechnicalPreview",
    "getMicroAnalysis",
    "getRecommendations",
  ]),
  backtest: Object.freeze([
    "runBacktest",
    "runPortfolioBacktest",
    "analyzePortfolioRobustness",
  ]),
  account: Object.freeze([
    "saveUserProfile",
    "getUserProfile",
    "getUserScreenerPresets",
    "saveUserScreenerPresets",
  ]),
});

const RETIRED_SCHEDULED_FUNCTIONS = Object.freeze([
  "scheduledDataCollection",
  "scheduledUsDataCollection",
  "scheduledUsPriceCollection",
  "scheduledUsFundamentalCollection",
  "scheduledUsProfileCollection",
  "scheduledUsTechnicalCollection",
  "scheduledDowJonesConstituentSync",
  "scheduledKrIndustrySync",
  "scheduledKospi200UniverseRestore",
  "scheduledPointInTimeSnapshots",
  "scheduledKospi200DataBackfill",
  "scheduledOfficialLifecycleSync",
]);

module.exports = {
  FUNCTION_CODEBASE_MANIFEST,
  RETIRED_SCHEDULED_FUNCTIONS,
};
