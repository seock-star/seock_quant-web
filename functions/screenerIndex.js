const crypto = require("crypto");

const SCREENER_INDEX_VERSION = 1;
const SCREENER_INDEX_PAGE_SIZE = 100;
const SCREENER_CACHE_TTL_MS = 5 * 60 * 1000;
const SCREENER_INDEX_MAX_AGE_MS = 24 * 60 * 60 * 1000;

const INDEX_FIELDS = Object.freeze([
  "market",
  "ticker",
  "name",
  "exchange",
  "exchangeMic",
  "marketCategory",
  "industry",
  "sector",
  "currency",
  "price",
  "marketCap",
  "volume",
  "beta",
  "per",
  "forwardPer",
  "peg",
  "pbr",
  "pfcf",
  "roe",
  "roic",
  "gpm",
  "opMargin",
  "niMargin",
  "debtRatio",
  "priceChangePct",
  "rsi",
  "adx",
  "cci",
  "cmf",
  "high52wGap",
  "sma20Gap",
  "sma60Gap",
  "volumeRatio20",
  "bbPercentB",
  "macdSignal",
  "obvTrend",
  "technicalUpdatedAt",
  "updatedAt",
]);

function compactScreenerStock(stock) {
  return Object.fromEntries(
    INDEX_FIELDS
      .filter((field) => stock[field] !== undefined)
      .map((field) => [field, stock[field]])
  );
}

function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, item]) => [key, stable(item)])
    );
  }
  return value;
}

function requestHash(value) {
  return crypto
    .createHash("sha256")
    .update(JSON.stringify(stable(value)))
    .digest("hex");
}

function encodeCursor({ signature, offset }) {
  return Buffer.from(
    JSON.stringify({ v: 1, signature, offset: Math.max(0, Number(offset) || 0) })
  ).toString("base64url");
}

function decodeCursor(value, expectedSignature) {
  if (!value) return null;
  try {
    const parsed = JSON.parse(
      Buffer.from(String(value), "base64url").toString("utf8")
    );
    if (
      parsed.v !== 1 ||
      parsed.signature !== expectedSignature ||
      !Number.isSafeInteger(parsed.offset) ||
      parsed.offset < 0
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function filterAndSortStocks(stocks, { filters, descriptive, sortBy, sortDirection }) {
  const filtered = stocks.filter((stock) => {
    const stockExchange =
      stock.market === "kr"
        ? stock.marketCategory
        : stock.exchangeMic || stock.exchange;
    if (descriptive.exchange && stockExchange !== descriptive.exchange) return false;
    if (descriptive.industry && stock.industry !== descriptive.industry) return false;
    if (descriptive.sector && stock.sector !== descriptive.sector) return false;
    return Object.entries(filters || {}).every(([key, filter]) => {
      if (typeof filter === "string") {
        return ["전체", "?꾩껜", "Any", ""].includes(filter) ||
          stock[key] === filter;
      }
      if (stock[key] == null) return false;
      if (filter.min != null && stock[key] < filter.min) return false;
      if (filter.max != null && stock[key] > filter.max) return false;
      return true;
    });
  });
  const direction = sortDirection === "asc" ? 1 : -1;
  filtered.sort((left, right) => {
    const a = left[sortBy];
    const b = right[sortBy];
    if (a == null && b == null) {
      return String(left.ticker).localeCompare(String(right.ticker));
    }
    if (a == null) return 1;
    if (b == null) return -1;
    const compared =
      typeof a === "string" || typeof b === "string"
        ? String(a).localeCompare(String(b))
        : Number(a) - Number(b);
    return compared === 0
      ? String(left.ticker).localeCompare(String(right.ticker))
      : compared * direction;
  });
  return filtered;
}

module.exports = {
  INDEX_FIELDS,
  SCREENER_CACHE_TTL_MS,
  SCREENER_INDEX_MAX_AGE_MS,
  SCREENER_INDEX_PAGE_SIZE,
  SCREENER_INDEX_VERSION,
  compactScreenerStock,
  decodeCursor,
  encodeCursor,
  filterAndSortStocks,
  requestHash,
};
