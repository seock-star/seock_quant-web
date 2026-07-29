import {
  CartesianGrid, Line, LineChart, ReferenceLine,
  ResponsiveContainer, Tooltip, XAxis, YAxis,
} from "recharts";

export default function MarketHistoryChart({ data, unit = "" }) {
  if (!data?.length) return <div className="preview-state">표시할 과거 데이터가 없습니다.</div>;
  return (
    <div className="market-history-chart">
      <ResponsiveContainer width="100%" height={320}>
        <LineChart data={data} margin={{ top: 10, right: 18, left: 4, bottom: 4 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="#e5e9f1" />
          <XAxis dataKey="date" minTickGap={45} tick={{ fontSize: 11 }} />
          <YAxis domain={["auto", "auto"]} tick={{ fontSize: 11 }} />
          <Tooltip formatter={(value) => [`${Number(value).toFixed(2)}${unit}`, "값"]} />
          <ReferenceLine y={0} stroke="#aab2c1" />
          <Line dataKey="value" type="monotone" stroke="#5b50dc" strokeWidth={2} dot={false} />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}
