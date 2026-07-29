const KOSPI200_INDEX_ID = "KOSPI200";
const KODEX200_FUND_ID = "2ETF01";
const KODEX200_SOURCE_URL =
  "https://m.samsungfund.com/api/v1/kodex/product-pdf/2ETF01.do";

function isoDate(value) {
  const digits = String(value || "").replace(/\D/g, "");
  if (digits.length !== 8) return null;
  return `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}`;
}

function compactDate(value) {
  return String(value || "").replace(/\D/g, "").slice(0, 8);
}

function monthEndDates(startDate, endDate) {
  const start = new Date(`${startDate}T00:00:00Z`);
  const end = new Date(`${endDate}T00:00:00Z`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || start > end) {
    return [];
  }
  const cursor = new Date(
    Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0)
  );
  const dates = [];
  while (cursor <= end) {
    dates.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(1);
    cursor.setUTCMonth(cursor.getUTCMonth() + 2);
    cursor.setUTCDate(0);
  }
  const finalDate = end.toISOString().slice(0, 10);
  if (!dates.length || dates.at(-1) !== finalDate) dates.push(finalDate);
  return dates;
}

function normalizeKodexPdf(payload, requestedDate) {
  const pdf = payload?.pdf || {};
  const members = (pdf.list || [])
    // KRX short codes are normally numeric, but temporary/new-listing codes can
    // contain an uppercase letter (for example 0126Z0). Excluding those would
    // silently turn a 200-member universe into 199.
    .filter((row) => /^[0-9A-Z]{6}$/.test(String(row.itmNo || "")))
    .map((row) => ({
      ticker: String(row.itmNo),
      name: String(row.secNm || row.itmNo),
      weightPct:
        row.ratio == null || row.ratio === "" ? null : Number(row.ratio),
      quantity:
        row.applyQ == null || row.applyQ === "" ? null : Number(row.applyQ),
      evaluatedAmount:
        row.evalA == null || row.evalA === "" ? null : Number(row.evalA),
    }))
    .sort((a, b) => a.ticker.localeCompare(b.ticker));
  return {
    requestedDate,
    observedDate: isoDate(pdf.gijunYMD) || requestedDate,
    members,
    rawItemCount: Number(pdf.totalCnt) || (pdf.list || []).length,
  };
}

function diffMembers(previousMembers, nextMembers) {
  const previous = new Map(previousMembers.map((item) => [item.ticker, item]));
  const next = new Map(nextMembers.map((item) => [item.ticker, item]));
  const added = [...next.values()].filter((item) => !previous.has(item.ticker));
  const removed = [...previous.values()].filter((item) => !next.has(item.ticker));
  return { added, removed };
}

async function fetchKodex200Snapshot(requestedDate, fetchImpl = fetch) {
  const url = new URL(KODEX200_SOURCE_URL);
  url.searchParams.set("gijunYMD", compactDate(requestedDate).replace(
    /(\d{4})(\d{2})(\d{2})/,
    "$1.$2.$3"
  ));
  let response;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    response = await fetchImpl(url, {
      headers: {
        accept: "application/json",
        "user-agent": "quant-web/1.0 KOSPI200 point-in-time backfill",
      },
    });
    if (response.ok) break;
    if (response.status !== 429 && response.status < 500) {
      throw new Error(`KODEX 200 PDF lookup failed (${response.status})`);
    }
    const retryAfter = Number(response.headers.get("retry-after")) || 0;
    await new Promise((resolve) =>
      setTimeout(resolve, Math.max(retryAfter * 1000, 1500 * (attempt + 1)))
    );
  }
  if (!response?.ok) {
    throw new Error(`KODEX 200 PDF lookup failed (${response?.status || "network"})`);
  }
  return normalizeKodexPdf(await response.json(), requestedDate);
}

module.exports = {
  KOSPI200_INDEX_ID,
  KODEX200_FUND_ID,
  KODEX200_SOURCE_URL,
  diffMembers,
  fetchKodex200Snapshot,
  isoDate,
  monthEndDates,
  normalizeKodexPdf,
};
