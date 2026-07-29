function numberOrNull(value) {
  if (value == null || String(value).trim() === "") return null;
  const number = Number(String(value ?? "").replace(/,/g, ""));
  return Number.isFinite(number) ? number : null;
}

function clamp(value, minimum, maximum) {
  return Math.min(maximum, Math.max(minimum, value));
}

function dartAmount(row) {
  return numberOrNull(row?.thstrm_amount);
}

function findDartAccount(rows, names, statementTypes) {
  const candidates = rows.filter((row) => {
    const statementMatches =
      !statementTypes ||
      statementTypes.includes(row.sj_div) ||
      (statementTypes.includes("INCOME") && ["IS", "CIS"].includes(row.sj_div));
    return (
      statementMatches &&
      names.some((name) => String(row.account_nm || "").includes(name))
    );
  });
  return (
    candidates.find((row) =>
      names.some((name) => String(row.account_nm || "") === name)
    ) || candidates[0] || null
  );
}

function sumDartAccounts(rows, groups, statementTypes) {
  const values = groups
    .map((names) => dartAmount(findDartAccount(rows, names, statementTypes)))
    .filter((value) => value != null);
  return values.length ? values.reduce((sum, value) => sum + Math.abs(value), 0) : null;
}

function normalizeDartAnnualReport(rows, year) {
  const account = (names, statements) =>
    dartAmount(findDartAccount(rows, names, statements));
  const shortTermDebt = sumDartAccounts(
    rows,
    [["단기차입금"], ["유동성장기부채"], ["유동성사채"]],
    ["BS"]
  );
  const longTermDebt = sumDartAccounts(
    rows,
    [["장기차입금"], ["사채"]],
    ["BS"]
  );
  const combinedDepreciation = dartAmount(
    findDartAccount(
      rows,
      ["감가상각비와무형자산상각비", "감가상각비 및 무형자산상각비"],
      ["CF"]
    )
  );
  const depreciation =
    combinedDepreciation ??
    sumDartAccounts(
      rows,
      [["감가상각비"], ["무형자산상각비"]],
      ["CF"]
    );
  const capex = sumDartAccounts(
    rows,
    [["유형자산의 취득"], ["무형자산의 취득"]],
    ["CF"]
  );
  return {
    year: Number(year),
    periodEnd: `${year}-12-31`,
    ebit: account(["영업이익"], ["INCOME"]),
    pretaxIncome: account(["법인세비용차감전순이익", "법인세비용차감전이익"], ["INCOME"]),
    taxExpense: account(["법인세비용"], ["INCOME"]),
    depreciationAmortization: depreciation,
    capex,
    currentAssets: account(["유동자산"], ["BS"]),
    currentLiabilities: account(["유동부채"], ["BS"]),
    cash: account(["현금및현금성자산", "현금 및 현금성자산"], ["BS"]),
    shortTermDebt,
    longTermDebt,
    interestExpense:
      account(["이자의 지급"], ["CF"]) ??
      account(["이자비용"], ["INCOME"]),
    operatingCashFlow: account(
      [
        "영업활동으로 인한 현금흐름",
        "영업활동현금흐름",
        "영업활동 현금흐름",
      ],
      ["CF"]
    ),
    sharesOutstanding: null,
    source: "DART",
  };
}

const FINNHUB_CONCEPTS = {
  ebit: [
    "us-gaap_OperatingIncomeLoss",
    "us-gaap_IncomeLossFromContinuingOperationsBeforeIncomeTaxesExtraordinaryItemsNoncontrollingInterest",
  ],
  pretaxIncome: [
    "us-gaap_IncomeLossFromContinuingOperationsBeforeIncomeTaxesExtraordinaryItemsNoncontrollingInterest",
    "us-gaap_IncomeLossFromContinuingOperationsBeforeIncomeTaxesMinorityInterestAndIncomeLossFromEquityMethodInvestments",
  ],
  taxExpense: [
    "us-gaap_IncomeTaxExpenseBenefit",
    "us-gaap_CurrentIncomeTaxExpenseBenefit",
  ],
  depreciationAmortization: [
    "us-gaap_DepreciationDepletionAndAmortization",
    "us-gaap_DepreciationDepletionAndAmortizationPropertyPlantAndEquipment",
    "us-gaap_Depreciation",
  ],
  capex: [
    "us-gaap_PaymentsToAcquirePropertyPlantAndEquipment",
    "us-gaap_PaymentsForAdditionsToPropertyPlantAndEquipment",
  ],
  currentAssets: ["us-gaap_AssetsCurrent"],
  currentLiabilities: ["us-gaap_LiabilitiesCurrent"],
  cash: [
    "us-gaap_CashAndCashEquivalentsAtCarryingValue",
    "us-gaap_CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents",
  ],
  shortTermDebt: [
    "us-gaap_LongTermDebtCurrent",
    "us-gaap_ShortTermBorrowings",
    "us-gaap_ShortTermDebtCurrent",
  ],
  longTermDebt: [
    "us-gaap_LongTermDebtNoncurrent",
    "us-gaap_LongTermDebt",
  ],
  interestExpense: [
    "us-gaap_InterestExpenseNonOperating",
    "us-gaap_InterestAndDebtExpense",
    "us-gaap_InterestExpense",
  ],
  operatingCashFlow: [
    "us-gaap_NetCashProvidedByUsedInOperatingActivities",
    "us-gaap_NetCashProvidedByUsedInOperatingActivitiesContinuingOperations",
  ],
  sharesOutstanding: [
    "us-gaap_CommonStockSharesOutstanding",
    "dei_EntityCommonStockSharesOutstanding",
  ],
};

function finnhubReportRows(filing) {
  return [
    ...(filing?.report?.bs || []),
    ...(filing?.report?.cf || []),
    ...(filing?.report?.ic || []),
  ];
}

function finnhubConceptValue(rows, concepts) {
  for (const concept of concepts) {
    const matches = rows.filter((row) => row.concept === concept);
    if (matches.length) {
      const value = numberOrNull(matches[0].value);
      if (value != null) return value;
    }
  }
  return null;
}

function normalizeFinnhubAnnualReports(filings) {
  const byYear = new Map();
  [...(filings || [])]
    .filter((filing) => Number(filing.year) && filing.report)
    .sort((left, right) =>
      String(right.filedDate || "").localeCompare(String(left.filedDate || ""))
    )
    .forEach((filing) => {
      const year = Number(filing.year);
      if (byYear.has(year)) return;
      const rows = finnhubReportRows(filing);
      const normalized = {
        year,
        periodEnd: String(filing.endDate || "").slice(0, 10) || `${year}-12-31`,
        filedDate: String(filing.filedDate || "").slice(0, 10) || null,
        source: "FINNHUB / SEC filing",
      };
      Object.entries(FINNHUB_CONCEPTS).forEach(([key, concepts]) => {
        normalized[key] = finnhubConceptValue(rows, concepts);
      });
      byYear.set(year, normalized);
    });
  return [...byYear.values()].sort((left, right) => left.year - right.year);
}

function calculateTaxRate(row) {
  if (row.pretaxIncome > 0 && row.taxExpense != null) {
    return clamp(row.taxExpense / row.pretaxIncome, 0, 0.4);
  }
  return 0.24;
}

function calculateOperatingNwc(row) {
  if (
    row.currentAssets == null ||
    row.currentLiabilities == null ||
    row.cash == null
  ) {
    return null;
  }
  return (
    row.currentAssets -
    row.cash -
    (row.currentLiabilities - (row.shortTermDebt || 0))
  );
}

function deriveFcffHistory(normalizedRows) {
  const sorted = [...(normalizedRows || [])].sort(
    (left, right) => left.year - right.year
  );
  const enriched = sorted.map((row, index) => {
    const taxRate = calculateTaxRate(row);
    const operatingNwc = calculateOperatingNwc(row);
    const previousNwc =
      index > 0 ? calculateOperatingNwc(sorted[index - 1]) : null;
    const changeInNwc =
      operatingNwc != null && previousNwc != null
        ? operatingNwc - previousNwc
        : null;
    let fcff = null;
    let formula = null;
    if (
      row.ebit != null &&
      row.depreciationAmortization != null &&
      row.capex != null &&
      changeInNwc != null
    ) {
      fcff =
        row.ebit * (1 - taxRate) +
        row.depreciationAmortization -
        row.capex -
        changeInNwc;
      formula = "EBIT(1-tax)+D&A-CAPEX-ΔNWC";
    } else if (
      row.operatingCashFlow != null &&
      row.interestExpense != null &&
      row.capex != null
    ) {
      fcff =
        row.operatingCashFlow +
        Math.abs(row.interestExpense) * (1 - taxRate) -
        row.capex;
      formula = "CFO+interest(1-tax)-CAPEX";
    }
    return {
      ...row,
      taxRate,
      operatingNwc,
      changeInNwc,
      totalDebt: (row.shortTermDebt || 0) + (row.longTermDebt || 0),
      fcff: Number.isFinite(fcff) ? fcff : null,
      formula,
    };
  });
  return enriched.filter((row) => row.fcff != null).slice(-5);
}

module.exports = {
  FINNHUB_CONCEPTS,
  deriveFcffHistory,
  normalizeDartAnnualReport,
  normalizeFinnhubAnnualReports,
};
