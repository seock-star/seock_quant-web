// ─── 속도계 모양 게이지 ──────────────────────────────────
// score: 0(안전) ~ 2(위험) 사이 값
// 반원을 초록(안전)-노랑(주의)-빨강(위험) 3구간으로 나누고, 바늘이 값에 따라 회전함

function polarToCartesian(cx, cy, r, angleDeg) {
  const rad = (angleDeg * Math.PI) / 180;
  return { x: cx + r * Math.cos(rad), y: cy - r * Math.sin(rad) };
}

// 반원 호(arc) 경로 그리기 (angle: 180=왼쪽 끝, 0=오른쪽 끝, 90=맨 위)
function arcPath(cx, cy, r, startAngle, endAngle) {
  const start = polarToCartesian(cx, cy, r, startAngle);
  const end = polarToCartesian(cx, cy, r, endAngle);
  return `M ${start.x} ${start.y} A ${r} ${r} 0 0 1 ${end.x} ${end.y}`;
}

function RiskGauge({ score, label, colorMap }) {
  const cx = 150;
  const cy = 150;
  const r = 110;

  const clamped = Math.max(0, Math.min(2, score));
  // score 0~2 를 각도 180(왼쪽)~0(오른쪽)으로 변환
  const needleAngle = 180 - (clamped / 2) * 180;
  const needleTip = polarToCartesian(cx, cy, r - 25, needleAngle);

  return (
    <svg viewBox="0 0 300 175" style={{ width: "100%", maxWidth: 320, margin: "0 auto", display: "block" }}>
      {/* 안전(초록) 구간: score 0~0.6 → 각도 180~126 */}
      <path d={arcPath(cx, cy, r, 180, 126)} stroke="#2e9e44" strokeWidth="24" fill="none" strokeLinecap="round" />
      {/* 주의(노랑) 구간: score 0.6~1.2 → 각도 126~72 */}
      <path d={arcPath(cx, cy, r, 126, 72)} stroke="#e0a800" strokeWidth="24" fill="none" strokeLinecap="round" />
      {/* 위험(빨강) 구간: score 1.2~2 → 각도 72~0 */}
      <path d={arcPath(cx, cy, r, 72, 0)} stroke="#d64545" strokeWidth="24" fill="none" strokeLinecap="round" />

      {/* 바늘 */}
      <line
        x1={cx}
        y1={cy}
        x2={needleTip.x}
        y2={needleTip.y}
        stroke="#333"
        strokeWidth="5"
        strokeLinecap="round"
      />
      <circle cx={cx} cy={cy} r="9" fill="#333" />

      {/* 중앙 라벨 */}
      <text x={cx} y={cy + 45} textAnchor="middle" fontSize="24" fontWeight="700" fill="#333">
        {label}
      </text>
    </svg>
  );
}

export default RiskGauge;
