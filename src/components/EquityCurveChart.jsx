import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

function EquityCurveChart({ data, mode = "return" }) {
  if (!data?.length) return null;
  const drawdown = mode === "drawdown";
  return (
    <ResponsiveContainer width="100%" height={320}>
      <LineChart data={data} margin={{ top: 8, right: 12, left: 4, bottom: 0 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="#e8eaf0" />
        <XAxis dataKey="date" minTickGap={45} tick={{ fontSize: 11 }} />
        <YAxis tickFormatter={(value) => `${value.toFixed(0)}%`} tick={{ fontSize: 11 }} />
        <Tooltip
          labelFormatter={(label) => `날짜 ${label}`}
          formatter={(value, name) => [`${Number(value).toFixed(2)}%`, name]}
        />
        <Legend />
        <ReferenceLine y={0} stroke="#a8afbd" />
        {drawdown ? (
          <Line
            type="monotone"
            dataKey="drawdown"
            name="낙폭"
            stroke="#dc5964"
            strokeWidth={2}
            dot={false}
          />
        ) : (
          <>
            <Line
              type="monotone"
              dataKey="strategy"
              name="전략 순수익률"
              stroke="#5a4fcf"
              strokeWidth={2.4}
              dot={false}
            />
            <Line
              type="monotone"
              dataKey="grossStrategy"
              name="비용 차감 전"
              stroke="#9b92df"
              strokeWidth={1.2}
              dot={false}
            />
            <Line
              type="monotone"
              dataKey="benchmark"
              name="KOSPI 200 ETF"
              stroke="#687386"
              strokeWidth={1.7}
              strokeDasharray="5 4"
              dot={false}
            />
          </>
        )}
      </LineChart>
    </ResponsiveContainer>
  );
}

export default EquityCurveChart;
