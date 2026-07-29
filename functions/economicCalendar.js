"use strict";

const US_RELEASES = Object.freeze([
  { releaseId: 10, name: "미국 소비자물가지수(CPI)", importance: "high", time: "08:30" },
  { releaseId: 54, name: "미국 PCE 물가지수", importance: "high", time: "08:30" },
  { releaseId: 46, name: "미국 생산자물가지수(PPI)", importance: "high", time: "08:30" },
  { releaseId: 50, name: "미국 고용보고서·실업률", importance: "high", time: "08:30" },
  { releaseId: 53, name: "미국 GDP", importance: "high", time: "08:30" },
  { releaseId: 9, name: "미국 소매판매", importance: "medium", time: "08:30" },
]);

const IMPORTANT_BOK_PATTERN =
  /(국내총생산|생산자물가지수|수출입물가지수|무역지수|국제수지|기업경기조사|경제심리지수)/;

function decodeHtml(value) {
  return String(value || "")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;|&#160;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&quot;/g, "\"")
    .replace(/\s+/g, " ")
    .trim();
}

function timeZoneOffsetMs(date, timeZone) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(date)
      .filter((part) => part.type !== "literal")
      .map((part) => [part.type, Number(part.value)])
  );
  return Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second
  ) - date.getTime();
}

function zonedLocalToIso(dateText, timeText, timeZone) {
  const [year, month, day] = dateText.split("-").map(Number);
  const [hour, minute] = timeText.split(":").map(Number);
  const localAsUtc = Date.UTC(year, month - 1, day, hour, minute, 0);
  let instant = localAsUtc;
  for (let index = 0; index < 2; index += 1) {
    instant = localAsUtc - timeZoneOffsetMs(new Date(instant), timeZone);
  }
  return new Date(instant).toISOString();
}

function createEvent({
  id,
  country,
  name,
  date,
  time,
  timeZone,
  importance,
  source,
  sourceUrl,
  timePrecision = "official",
  now = Date.now(),
}) {
  const scheduledAt = zonedLocalToIso(date, time, timeZone);
  return {
    id,
    country,
    name,
    scheduledAt,
    timeZone,
    importance,
    previous: null,
    estimate: null,
    actual: null,
    status: new Date(scheduledAt).getTime() <= now ? "released" : "upcoming",
    source,
    sourceUrl,
    timePrecision,
  };
}

function parseBokStatisticsCalendar(html, now = Date.now()) {
  const events = [];
  const rows = String(html || "").matchAll(
    /<tr[^>]*>[\s\S]*?<td[^>]*>\s*(\d{4}-\d{2}-\d{2})\s*<\/td>[\s\S]*?<td[^>]*>\s*(\d{1,2}:\d{2})\s*<\/td>[\s\S]*?<td[^>]*class=["'][^"']*title[^"']*["'][^>]*>([\s\S]*?)<\/td>/gi
  );
  for (const match of rows) {
    const name = decodeHtml(match[3]);
    if (!IMPORTANT_BOK_PATTERN.test(name)) continue;
    events.push(createEvent({
      id: `bok-stat-${match[1]}-${name}`.replace(/\s+/g, "-"),
      country: "KR",
      name,
      date: match[1],
      time: match[2].padStart(5, "0"),
      timeZone: "Asia/Seoul",
      importance: /국내총생산|생산자물가지수/.test(name) ? "high" : "medium",
      source: "한국은행 통계공표일정",
      sourceUrl:
        "https://www.bok.or.kr/portal/stats/statsPublictSchdul/listCldr.do?menuNo=200775",
      now,
    }));
  }
  return events;
}

function parseBokPolicyCalendar(html, year, now = Date.now()) {
  const events = [];
  const matches = String(html || "").matchAll(
    /<th[^>]*scope=["']row["'][^>]*>\s*(\d{1,2})월\s*(\d{1,2})일[^<]*<\/th>/gi
  );
  for (const match of matches) {
    const date = `${year}-${String(match[1]).padStart(2, "0")}-${String(match[2]).padStart(2, "0")}`;
    events.push(createEvent({
      id: `bok-rate-${date}`,
      country: "KR",
      name: "한국은행 기준금리 결정",
      date,
      time: "10:00",
      timeZone: "Asia/Seoul",
      importance: "high",
      source: "한국은행 통화정책방향 결정회의",
      sourceUrl:
        "https://www.bok.or.kr/portal/singl/crncyPolicyDrcMtg/listYear.do?menuNo=200755&mtgSe=A",
      timePrecision: "standard",
      now,
    }));
  }
  return events;
}

function parseFomcCalendar(html, year, now = Date.now()) {
  const yearMarker = `${year} FOMC Meetings`;
  const start = String(html || "").indexOf(yearMarker);
  if (start < 0) return [];
  const section = String(html).slice(start, String(html).indexOf(`${year - 1} FOMC Meetings`, start));
  const monthMap = {
    January: 1, February: 2, March: 3, April: 4, May: 5, June: 6,
    July: 7, August: 8, September: 9, October: 10, November: 11, December: 12,
  };
  return [...section.matchAll(
    /fomc-meeting__month[^>]*><strong>([A-Za-z]+)<\/strong>[\s\S]*?fomc-meeting__date[^>]*>\s*(?:\d{1,2}-)?(\d{1,2})\*?\s*<\/div>/gi
  )]
    .map((match) => {
      const month = monthMap[match[1]];
      if (!month) return null;
      const date = `${year}-${String(month).padStart(2, "0")}-${String(match[2]).padStart(2, "0")}`;
      return createEvent({
        id: `fomc-${date}`,
        country: "US",
        name: "FOMC 기준금리 결정",
        date,
        time: "14:00",
        timeZone: "America/New_York",
        importance: "high",
        source: "Federal Reserve FOMC calendar",
        sourceUrl: "https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm",
        timePrecision: "standard",
        now,
      });
    })
    .filter(Boolean);
}

function thirdFriday(year, month) {
  const first = new Date(Date.UTC(year, month - 1, 1));
  const firstFriday = 1 + ((5 - first.getUTCDay() + 7) % 7);
  return firstFriday + 14;
}

function createOptionExpirations(startDate, months = 3, now = Date.now()) {
  const start = new Date(`${startDate}T00:00:00Z`);
  return Array.from({ length: months }, (_, offset) => {
    const date = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + offset, 1));
    const year = date.getUTCFullYear();
    const month = date.getUTCMonth() + 1;
    const day = thirdFriday(year, month);
    const dateText = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    return createEvent({
      id: `us-options-${dateText}`,
      country: "US",
      name: "미국 월간 옵션 만기일",
      date: dateText,
      time: "16:00",
      timeZone: "America/New_York",
      importance: "medium",
      source: "미국 표준 월간 옵션 만기 규칙(셋째 금요일)",
      sourceUrl: "https://www.cboe.com/tradable_products/equity_indices_leaps_options/specifications/",
      timePrecision: "derived",
      now,
    });
  });
}

function mergeCalendarEvents(events, from, to) {
  const start = new Date(from).getTime();
  const end = new Date(to).getTime();
  const unique = new Map();
  events.flat().forEach((event) => {
    const at = new Date(event?.scheduledAt).getTime();
    if (!event?.id || !Number.isFinite(at) || at < start || at > end) return;
    unique.set(event.id, event);
  });
  return [...unique.values()].sort((left, right) =>
    left.scheduledAt.localeCompare(right.scheduledAt)
  );
}

module.exports = {
  US_RELEASES,
  createEvent,
  createOptionExpirations,
  mergeCalendarEvents,
  parseBokPolicyCalendar,
  parseBokStatisticsCalendar,
  parseFomcCalendar,
  zonedLocalToIso,
};
