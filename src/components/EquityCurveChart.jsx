import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ResponsiveContainer,
} from "recharts";

// data 형식 예시:
// [
//   { date: "2020-01-01", strategy: 0, benchmark: 0 },
//   { date: "2020-02-01", strategy: 3.2, benchmark: 1.5 },
//   ...
// ]
// strategy/benchmark 값은 "누적 수익률(%)" 기준

function EquityCurveChart({ data, benchmarkLabel }) {
  if (!data || data.length === 0) return null;

  return (
    <ResponsiveContainer width="100%" height={320}>
      <LineChart data={data} margin={{ top: 10, right: 20, left: 0, bottom: 0 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="#eee" />
        <XAxis dataKey="date" tick={{ fontSize: 11 }} />
        <YAxis
          tick={{ fontSize: 11 }}
          tickFormatter={(v) => `${v}%`}
        />
        <Tooltip formatter={(value) => `${value.toFixed(2)}%`} />
        <Legend />
        <Line
          type="monotone"
          dataKey="strategy"
          name="전략 수익률"
          stroke="#6d5bd0"
          strokeWidth={2}
          dot={false}
        />
        {benchmarkLabel && (
          <Line
            type="monotone"
            dataKey="benchmark"
            name={benchmarkLabel}
            stroke="#999"
            strokeWidth={2}
            strokeDasharray="4 4"
            dot={false}
          />
        )}
      </LineChart>
    </ResponsiveContainer>
  );
}

export default EquityCurveChart;
