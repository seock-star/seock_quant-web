import {
  Bar, CartesianGrid, ComposedChart, Legend, Line,
  ResponsiveContainer, Tooltip, XAxis, YAxis,
} from "recharts";

export default function TechnicalPreviewChart({ data }) {
  if (!Array.isArray(data) || data.length < 2) {
    return <div className="preview-state">가격 이력이 아직 충분하지 않습니다. 다음 배치 수집 후 자동으로 채워집니다.</div>;
  }
  return (
    <div className="technical-chart">
      <ResponsiveContainer width="100%" height={390}>
        <ComposedChart data={data} margin={{ top: 15, right: 15, left: 5, bottom: 5 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="#e4e9f2" />
          <XAxis dataKey="date" minTickGap={32} tick={{ fontSize: 11 }} />
          <YAxis yAxisId="price" domain={["auto", "auto"]} tick={{ fontSize: 11 }} />
          <YAxis yAxisId="volume" orientation="right" tick={false} axisLine={false} />
          <Tooltip formatter={(value, name) => [
            Number(value).toLocaleString(undefined, { maximumFractionDigits: 2 }),
            name,
          ]} />
          <Legend />
          <Bar yAxisId="volume" dataKey="volume" name="거래량" fill="#dce2ee" opacity={0.55} />
          <Line yAxisId="price" type="monotone" dataKey="close" name="종가" stroke="#171f32" dot={false} strokeWidth={2} />
          <Line yAxisId="price" type="monotone" dataKey="sma20" name="20일선" stroke="#5b50dc" dot={false} connectNulls />
          <Line yAxisId="price" type="monotone" dataKey="sma60" name="60일선" stroke="#e38b2c" dot={false} connectNulls />
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}
