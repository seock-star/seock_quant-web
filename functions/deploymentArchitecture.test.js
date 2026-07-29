"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const {
  FUNCTION_CODEBASE_MANIFEST,
  RETIRED_SCHEDULED_FUNCTIONS,
} = require("./functionCodebaseManifest");

const indexSource = fs.readFileSync(path.join(__dirname, "index.js"), "utf8");

test("only the consolidated dispatcher remains as a scheduled export", () => {
  const scheduledExports = [
    ...indexSource.matchAll(
      /exports\.([A-Za-z0-9_]+)\s*=\s*onSchedule\s*\(/g
    ),
  ].map((match) => match[1]);
  assert.deepEqual(scheduledExports, ["scheduledMaintenanceDispatcher"]);
});

test("retired scheduled functions cannot be re-exported accidentally", () => {
  for (const functionName of RETIRED_SCHEDULED_FUNCTIONS) {
    assert.equal(
      new RegExp(`exports\\.${functionName}\\s*=`).test(indexSource),
      false,
      `${functionName} must stay retired`
    );
  }
});

test("future codebase groups do not claim the same function twice", () => {
  const claimed = Object.values(FUNCTION_CODEBASE_MANIFEST).flat();
  assert.equal(new Set(claimed).size, claimed.length);
});
