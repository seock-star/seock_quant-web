import { useState } from "react";

function MetricLabel({ metric }) {
  const [open, setOpen] = useState(false);

  return (
    <div className="metric-label-wrap">
      <button
        type="button"
        className="metric-label-btn"
        onClick={() => setOpen((v) => !v)}
      >
        {metric.label}
        <span className="info-icon">ⓘ</span>
      </button>
      {open && (
        <div className="metric-tooltip">
          {metric.tooltip}
          <button
            type="button"
            className="metric-tooltip-close"
            onClick={() => setOpen(false)}
          >
            닫기
          </button>
        </div>
      )}
    </div>
  );
}

export default MetricLabel;
