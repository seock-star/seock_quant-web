"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { normalizeRequiredMarket } = require("./screenerRequest");

test("screener requires one explicit market", () => {
  assert.equal(normalizeRequiredMarket("KR"), "kr");
  assert.equal(normalizeRequiredMarket("us"), "us");
  assert.throws(() => normalizeRequiredMarket(), /kr 또는 us/);
  assert.throws(() => normalizeRequiredMarket("both"), /kr 또는 us/);
});
