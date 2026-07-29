const test = require("node:test");
const assert = require("node:assert/strict");
const {
  diffMembers,
  monthEndDates,
  normalizeKodexPdf,
} = require("./kospi200Universe");

test("monthEndDates keeps monthly observations and the requested final date", () => {
  assert.deepEqual(monthEndDates("2025-01-01", "2025-03-15"), [
    "2025-01-31",
    "2025-02-28",
    "2025-03-15",
  ]);
});

test("normalizeKodexPdf removes cash and normalizes stock members", () => {
  const normalized = normalizeKodexPdf(
    {
      pdf: {
        gijunYMD: "20251215",
        totalCnt: 3,
        list: [
          { itmNo: "KRD010010001", secNm: "원화예금" },
          { itmNo: "005930", secNm: "삼성전자", ratio: "25.86" },
          { itmNo: "000660", secNm: "SK하이닉스", ratio: "16.25" },
          { itmNo: "0126Z0", secNm: "임시코드 종목", ratio: "0.06" },
        ],
      },
    },
    "2025-12-15"
  );
  assert.equal(normalized.observedDate, "2025-12-15");
  assert.equal(normalized.members.length, 3);
  assert.deepEqual(
    normalized.members.map((member) => member.ticker),
    ["000660", "005930", "0126Z0"]
  );
  assert.equal(normalized.members[1].weightPct, 25.86);
});

test("diffMembers produces deterministic additions and removals", () => {
  const previous = [
    { ticker: "000001", name: "A" },
    { ticker: "000002", name: "B" },
  ];
  const next = [
    { ticker: "000002", name: "B" },
    { ticker: "000003", name: "C" },
  ];
  const result = diffMembers(previous, next);
  assert.deepEqual(result.added.map((item) => item.ticker), ["000003"]);
  assert.deepEqual(result.removed.map((item) => item.ticker), ["000001"]);
});
