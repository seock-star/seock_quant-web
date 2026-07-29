const assert = require("node:assert/strict");
const test = require("node:test");
const {
  deriveFcffHistory,
  normalizeDartAnnualReport,
  normalizeFinnhubAnnualReports,
} = require("./financialHistory");

test("FCFF uses after-tax EBIT, D&A, CAPEX and working-capital change", () => {
  const history = deriveFcffHistory([
    {
      year: 2023,
      ebit: 100,
      pretaxIncome: 100,
      taxExpense: 20,
      depreciationAmortization: 10,
      capex: 15,
      currentAssets: 80,
      currentLiabilities: 50,
      cash: 10,
      shortTermDebt: 5,
      longTermDebt: 20,
    },
    {
      year: 2024,
      ebit: 120,
      pretaxIncome: 100,
      taxExpense: 20,
      depreciationAmortization: 12,
      capex: 18,
      currentAssets: 90,
      currentLiabilities: 55,
      cash: 10,
      shortTermDebt: 5,
      longTermDebt: 20,
    },
  ]);
  assert.equal(history.length, 1);
  assert.equal(history[0].changeInNwc, 5);
  assert.equal(history[0].fcff, 85);
  assert.equal(history[0].formula, "EBIT(1-tax)+D&A-CAPEX-ΔNWC");
});

test("DART normalizer maps core Korean accounts", () => {
  const rows = [
    { sj_div: "IS", account_nm: "영업이익", thstrm_amount: "1,000" },
    { sj_div: "IS", account_nm: "법인세비용차감전순이익", thstrm_amount: "900" },
    { sj_div: "IS", account_nm: "법인세비용", thstrm_amount: "180" },
    { sj_div: "BS", account_nm: "유동자산", thstrm_amount: "2,000" },
    { sj_div: "BS", account_nm: "유동부채", thstrm_amount: "1,000" },
    { sj_div: "BS", account_nm: "현금및현금성자산", thstrm_amount: "300" },
    { sj_div: "CF", account_nm: "감가상각비", thstrm_amount: "100" },
    { sj_div: "CF", account_nm: "유형자산의 취득", thstrm_amount: "-200" },
  ];
  const normalized = normalizeDartAnnualReport(rows, 2024);
  assert.equal(normalized.ebit, 1000);
  assert.equal(normalized.cash, 300);
  assert.equal(normalized.capex, 200);
});

test("Finnhub normalizer keeps the latest filing for each year", () => {
  const filings = [
    {
      year: 2024,
      filedDate: "2024-11-01",
      endDate: "2024-09-30",
      report: {
        ic: [
          {
            concept: "us-gaap_OperatingIncomeLoss",
            value: 100,
          },
        ],
      },
    },
    {
      year: 2024,
      filedDate: "2024-10-01",
      report: {
        ic: [
          {
            concept: "us-gaap_OperatingIncomeLoss",
            value: 50,
          },
        ],
      },
    },
  ];
  const normalized = normalizeFinnhubAnnualReports(filings);
  assert.equal(normalized.length, 1);
  assert.equal(normalized[0].ebit, 100);
});

test("missing statement values stay null instead of becoming zero", () => {
  const normalized = normalizeDartAnnualReport(
    [{ sj_div: "IS", account_nm: "영업이익", thstrm_amount: "100" }],
    2024
  );
  assert.equal(normalized.ebit, 100);
  assert.equal(normalized.capex, null);
  assert.equal(normalized.cash, null);
});

test("FCFF falls back to CFO plus after-tax interest minus CAPEX", () => {
  const history = deriveFcffHistory([
    {
      year: 2024,
      pretaxIncome: 100,
      taxExpense: 20,
      operatingCashFlow: 120,
      interestExpense: 10,
      capex: 40,
    },
  ]);
  assert.equal(history.length, 1);
  assert.equal(history[0].fcff, 88);
  assert.equal(history[0].formula, "CFO+interest(1-tax)-CAPEX");
});

test("DART normalizer accepts historical spaced operating-cash-flow label", () => {
  const normalized = normalizeDartAnnualReport(
    [
      {
        sj_div: "CF",
        account_nm: "영업활동 현금흐름",
        thstrm_amount: "1,234",
      },
    ],
    2021
  );
  assert.equal(normalized.operatingCashFlow, 1234);
});
