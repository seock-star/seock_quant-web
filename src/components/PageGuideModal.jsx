import { useEffect, useRef, useState } from "react";

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
].join(",");

export default function PageGuideModal({ guide, onClose }) {
  const [index, setIndex] = useState(0);
  const modalRef = useRef(null);

  useEffect(() => {
    const modal = modalRef.current;
    const previouslyFocused = document.activeElement;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const initialFocus = modal?.querySelector(FOCUSABLE_SELECTOR) || modal;
    initialFocus?.focus();

    const handleKeyDown = (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== "Tab" || !modal) return;
      const focusable = [...modal.querySelectorAll(FOCUSABLE_SELECTOR)]
        .filter((element) => !element.hasAttribute("disabled"));
      if (!focusable.length) {
        event.preventDefault();
        modal.focus();
        return;
      }
      const first = focusable[0];
      const last = focusable.at(-1);
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      document.body.style.overflow = previousOverflow;
      previouslyFocused?.focus?.();
    };
  }, [onClose]);

  if (!guide) return null;
  const [title, description] = guide.slides[index];
  return (
    <div className="guide-overlay" onMouseDown={(event) => {
      if (event.target === event.currentTarget) onClose();
    }}>
      <section
        ref={modalRef}
        className="guide-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="page-guide-title"
        aria-describedby="page-guide-description"
        tabIndex="-1"
      >
        <button className="guide-close" onClick={onClose} aria-label="가이드 닫기">×</button>
        <span className="eyebrow">PAGE GUIDE · {index + 1}/{guide.slides.length}</span>
        <h2 id="page-guide-title">{guide.title}</h2>
        <div className="guide-illustration">{String(index + 1).padStart(2, "0")}</div>
        <h3>{title}</h3>
        <p id="page-guide-description">{description}</p>
        <div className="guide-dots">{guide.slides.map((_, dot) =>
          <button key={dot} className={dot === index ? "active" : ""} onClick={() => setIndex(dot)} aria-label={`${dot + 1}번째 설명`} />)}
        </div>
        <footer>
          <button disabled={index === 0} onClick={() => setIndex((value) => value - 1)}>이전</button>
          {index < guide.slides.length - 1
            ? <button className="primary-action" onClick={() => setIndex((value) => value + 1)}>다음</button>
            : <button className="primary-action" onClick={onClose}>시작하기</button>}
        </footer>
      </section>
    </div>
  );
}
