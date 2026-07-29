const assert = require("node:assert/strict");
const test = require("node:test");
const {
  compactScreenerStock,
  decodeCursor,
  encodeCursor,
  filterAndSortStocks,
  requestHash,
} = require("./screenerIndex");

test("screener index keeps only public filter and result fields", () => {
  const compact = compactScreenerStock({
    market: "kr",
    ticker: "000020",
    name: "Dongwha",
    per: 9,
    privatePayload: "must-not-be-indexed",
  });
  assert.equal(compact.per, 9);
  assert.equal(compact.privatePayload, undefined);
});

test("screener request hash is stable across object key order", () => {
  assert.equal(
    requestHash({ market: "kr", filters: { per: { max: 15 } } }),
    requestHash({ filters: { per: { max: 15 } }, market: "kr" })
  );
});

test("opaque cursor is bound to its query signature", () => {
  const cursor = encodeCursor({ signature: "abc", offset: 50 });
  assert.deepEqual(decodeCursor(cursor, "abc"), {
    v: 1,
    signature: "abc",
    offset: 50,
  });
  assert.equal(decodeCursor(cursor, "different"), null);
});

test("filtering excludes missing metrics and sorting is deterministic", () => {
  const stocks = [
    { market: "kr", ticker: "2", per: null },
    { market: "kr", ticker: "3", per: 8 },
    { market: "kr", ticker: "1", per: 8 },
  ];
  const result = filterAndSortStocks(stocks, {
    filters: { per: { max: 15 } },
    descriptive: {},
    sortBy: "per",
    sortDirection: "asc",
  });
  assert.deepEqual(result.map((stock) => stock.ticker), ["1", "3"]);
});
