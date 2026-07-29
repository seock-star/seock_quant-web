const assert = require("node:assert/strict");
const test = require("node:test");
const AdmZip = require("adm-zip");
const {
  diffSymbols,
  parseDiaHoldingsXlsx,
  symbolsChecksum,
} = require("./dowJonesUniverse");

function fakeDiaWorkbook(symbols) {
  const strings = ["Name", "Ticker Symbol"];
  symbols.forEach((symbol, index) => strings.push(`Company ${index + 1}`, symbol));
  const shared =
    '<?xml version="1.0"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    strings.map((value) => `<si><t>${value}</t></si>`).join("") +
    "</sst>";
  const rows = [
    '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>',
    ...symbols.map(
      (_symbol, index) =>
        `<row r="${index + 2}"><c r="A${index + 2}" t="s"><v>${index * 2 + 2}</v></c>` +
        `<c r="B${index + 2}" t="s"><v>${index * 2 + 3}</v></c></row>`
    ),
  ];
  const sheet =
    '<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    `<sheetData>${rows.join("")}</sheetData></worksheet>`;
  const zip = new AdmZip();
  zip.addFile("xl/sharedStrings.xml", Buffer.from(shared));
  zip.addFile("xl/worksheets/sheet1.xml", Buffer.from(sheet));
  return zip.toBuffer();
}

test("DIA workbook parser accepts exactly 30 unique stock tickers", () => {
  const symbols = Array.from({ length: 30 }, (_item, index) => `T${index}`);
  const parsed = parseDiaHoldingsXlsx(fakeDiaWorkbook(symbols));
  assert.equal(parsed.length, 30);
  assert.deepEqual(parsed.map((row) => row.ticker).sort(), symbols.sort());
});

test("DIA workbook parser rejects incomplete holdings", () => {
  assert.throws(
    () => parseDiaHoldingsXlsx(fakeDiaWorkbook(["AAPL", "MSFT"])),
    /expected 30/
  );
});

test("DJIA change detection and checksum are deterministic", () => {
  assert.deepEqual(diffSymbols(["A", "B"], ["B", "C"]), {
    added: ["C"],
    removed: ["A"],
  });
  assert.equal(symbolsChecksum(["B", "A"]), symbolsChecksum(["A", "B"]));
});
