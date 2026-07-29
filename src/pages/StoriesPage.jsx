import { useMemo, useState } from "react";
import { DAILY_TIPS } from "../data/dailyTips";

const READ_KEY = "quant-start-read-stories-v1";

function readStoredIds() {
  try {
    const value = JSON.parse(localStorage.getItem(READ_KEY) || "[]");
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

export default function StoriesPage() {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("전체");
  const [readIds, setReadIds] = useState(readStoredIds);
  const categories = ["전체", ...new Set(DAILY_TIPS.map((story) => story.category))];
  const stories = useMemo(() => DAILY_TIPS.map((story, index) => ({
    ...story,
    id: `story-${index + 1}`,
  })).filter((story) => {
    const matchesCategory = category === "전체" || story.category === category;
    const keyword = query.trim().toLowerCase();
    const matchesQuery = !keyword || `${story.title} ${story.summary} ${story.lesson} ${story.source || ""} ${(story.tags || []).join(" ")}`
      .toLowerCase().includes(keyword);
    return matchesCategory && matchesQuery;
  }), [category, query]);

  const toggleRead = (id) => {
    const next = readIds.includes(id)
      ? readIds.filter((value) => value !== id)
      : [...readIds, id];
    localStorage.setItem(READ_KEY, JSON.stringify(next));
    setReadIds(next);
  };

  return (
    <div className="stories-page">
      <header className="simple-page-head">
        <span className="eyebrow">FINANCIAL STORY LIBRARY</span>
        <h1>오늘의 이야기 보관함</h1>
        <p>시장 사건과 투자의 거장, 파생상품 이야기를 쉬운 말로 모았습니다.</p>
      </header>
      <section className="story-controls">
        <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="제목이나 내용 검색" />
        <div>{categories.map((item) => <button key={item} className={category === item ? "active" : ""} onClick={() => setCategory(item)}>{item}</button>)}</div>
        <span>{readIds.length}/{DAILY_TIPS.length}개 읽음</span>
      </section>
      <section className="story-grid">
        {stories.map((story) => {
          const isRead = readIds.includes(story.id);
          return <article key={story.id} className={isRead ? "read" : ""}>
            <div><span>{story.category}</span>{isRead && <b>읽음</b>}</div>
            <h2>{story.title}</h2>
            <p>{story.summary}</p>
            <aside><strong>기억할 점</strong>{story.lesson}</aside>
            {story.source && (
              <div className="story-source">
                <span>참고</span>
                {story.sourceUrl
                  ? <a href={story.sourceUrl} target="_blank" rel="noreferrer">{story.source}</a>
                  : <small>{story.source}</small>}
              </div>
            )}
            <button onClick={() => toggleRead(story.id)}>{isRead ? "읽지 않음으로 표시" : "읽음으로 표시"}</button>
          </article>;
        })}
        {stories.length === 0 && <div className="empty-results">검색 결과가 없습니다.</div>}
      </section>
    </div>
  );
}
