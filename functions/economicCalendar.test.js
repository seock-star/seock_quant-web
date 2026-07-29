"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const {
  createOptionExpirations,
  parseBokPolicyCalendar,
  parseBokStatisticsCalendar,
  parseFomcCalendar,
  zonedLocalToIso,
} = require("./economicCalendar");

test("US release time is converted to Korea-compatible UTC with DST", () => {
  assert.equal(
    zonedLocalToIso("2026-07-29", "08:30", "America/New_York"),
    "2026-07-29T12:30:00.000Z"
  );
  assert.equal(
    zonedLocalToIso("2026-01-29", "08:30", "America/New_York"),
    "2026-01-29T13:30:00.000Z"
  );
});

test("BOK statistics parser keeps only important official releases", () => {
  const html = `
    <tr><td>2026-07-23</td><td>8:00</td><td class="title"><p>2026년 2/4분기 실질 국내총생산(속보)</p></td></tr>
    <tr><td>2026-07-28</td><td>6:00</td><td class="title"><p>소비자동향조사 결과</p></td></tr>`;
  const events = parseBokStatisticsCalendar(html, Date.parse("2026-07-20T00:00:00Z"));
  assert.equal(events.length, 1);
  assert.equal(events[0].scheduledAt, "2026-07-22T23:00:00.000Z");
});

test("BOK policy parser and FOMC parser use official meeting dates", () => {
  const bok = parseBokPolicyCalendar(
    '<tr><th scope="row">07월 16일(목)</th></tr>',
    2026
  );
  assert.equal(bok[0].name, "한국은행 기준금리 결정");
  const fed = parseFomcCalendar(
    `2026 FOMC Meetings
     <div class="fomc-meeting__month"><strong>July</strong></div>
     <div class="fomc-meeting__date">28-29</div>
     2025 FOMC Meetings`,
    2026
  );
  assert.equal(fed[0].scheduledAt, "2026-07-29T18:00:00.000Z");
});

test("standard option expiration is the third Friday", () => {
  const [event] = createOptionExpirations("2026-07-01", 1);
  assert.equal(event.id, "us-options-2026-07-17");
});
