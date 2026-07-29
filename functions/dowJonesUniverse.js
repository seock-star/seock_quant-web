const crypto = require("crypto");
const AdmZip = require("adm-zip");

const DIA_HOLDINGS_URL =
  "https://www.ssga.com/library-content/products/fund-data/etfs/us/" +
  "holdings-daily-us-en-dia.xlsx";

const DEFAULT_DJIA_SYMBOLS = [
  "MMM", "AXP", "AMGN", "AMZN", "AAPL", "BA", "CAT", "CVX", "CSCO", "KO",
  "DIS", "GOOGL", "GS", "HD", "HON", "IBM", "JNJ", "JPM", "MCD", "MRK",
  "MSFT", "NKE", "NVDA", "PG", "CRM", "SHW", "TRV", "UNH", "V", "WMT",
];

function decodeXml(value = "") {
  return value
    .replace(/<[^>]*>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_match, code) => String.fromCodePoint(Number(code)));
}

function parseSharedStrings(xml) {
  return [...String(xml).matchAll(/<si>([\s\S]*?)<\/si>/g)].map((match) =>
    [...match[1].matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)]
      .map((textMatch) => decodeXml(textMatch[1]))
      .join("")
  );
}

function parseWorksheetRows(xml, sharedStrings) {
  const rows = [];
  for (const rowMatch of String(xml).matchAll(/<row\b([^>]*)>([\s\S]*?)<\/row>/g)) {
    const row = {};
    for (const cellMatch of rowMatch[2].matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g)) {
      const reference = /\br="([A-Z]+)\d+"/.exec(cellMatch[1])?.[1];
      const raw = /<v>([\s\S]*?)<\/v>/.exec(cellMatch[2])?.[1];
      if (!reference || raw == null) continue;
      row[reference] = /\bt="s"/.test(cellMatch[1])
        ? sharedStrings[Number(raw)] ?? ""
        : decodeXml(raw);
    }
    rows.push(row);
  }
  return rows;
}

function normalizeTicker(value) {
  return String(value || "")
    .trim()
    .toUpperCase()
    .replace(/\s+US$/, "")
    .replace(/[^A-Z0-9.-]/g, "");
}

function parseDiaHoldingsXlsx(buffer) {
  const zip = new AdmZip(buffer);
  const sharedEntry = zip.getEntry("xl/sharedStrings.xml");
  const sheetEntry = zip.getEntry("xl/worksheets/sheet1.xml");
  if (!sharedEntry || !sheetEntry) throw new Error("DIA workbook structure missing");
  const sharedStrings = parseSharedStrings(sharedEntry.getData().toString("utf8"));
  const rows = parseWorksheetRows(
    sheetEntry.getData().toString("utf8"),
    sharedStrings
  );
  const headerIndex = rows.findIndex((row) =>
    Object.values(row).some((value) => /^ticker(?:\s+symbol)?$/i.test(String(value).trim()))
  );
  if (headerIndex < 0) throw new Error("DIA ticker header missing");
  const header = rows[headerIndex];
  const tickerColumn = Object.entries(header).find(([, value]) =>
    /^ticker(?:\s+symbol)?$/i.test(String(value).trim())
  )?.[0];
  const nameColumn = Object.entries(header).find(([, value]) =>
    /^(name|security name)$/i.test(String(value).trim())
  )?.[0];
  const symbols = rows
    .slice(headerIndex + 1)
    .map((row) => ({
      ticker: normalizeTicker(row[tickerColumn]),
      name: nameColumn ? String(row[nameColumn] || "").trim() : "",
    }))
    .filter((row) => /^[A-Z][A-Z0-9.-]{0,9}$/.test(row.ticker))
    .filter((row) => !["USD", "CASH"].includes(row.ticker));
  const unique = [...new Map(symbols.map((row) => [row.ticker, row])).values()];
  if (unique.length !== 30) {
    throw new Error(`DIA holdings validation failed: expected 30, got ${unique.length}`);
  }
  return unique.sort((left, right) => left.ticker.localeCompare(right.ticker));
}

function diffSymbols(previous, next) {
  const previousSet = new Set(previous || []);
  const nextSet = new Set(next || []);
  return {
    added: [...nextSet].filter((symbol) => !previousSet.has(symbol)).sort(),
    removed: [...previousSet].filter((symbol) => !nextSet.has(symbol)).sort(),
  };
}

function symbolsChecksum(symbols) {
  return crypto
    .createHash("sha256")
    .update([...(symbols || [])].sort().join(","))
    .digest("hex")
    .slice(0, 16);
}

module.exports = {
  DIA_HOLDINGS_URL,
  DEFAULT_DJIA_SYMBOLS,
  diffSymbols,
  parseDiaHoldingsXlsx,
  symbolsChecksum,
};
