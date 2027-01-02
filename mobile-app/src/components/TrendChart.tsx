import { View } from 'react-native';
import { Text } from './Text';
import Svg, { Circle, Defs, LinearGradient, Path, Stop } from 'react-native-svg';
import { fmtTokens } from '../lib/format';
import { usePalette } from '../lib/store';
import { monoFont } from '../lib/theme';

export interface TrendPoint {
  date: string;
  tokens: number;
  calls?: number;
}

/**
 * Signature line chart: one smooth line, gradient area, end dot.
 * Uses the desktop's token trend series; no external chart dependency beyond
 * react-native-svg.
 */
export function TrendChart({
  points,
  width,
  height = 128,
  unit = 'tok',
}: {
  points: TrendPoint[];
  width: number;
  height?: number;
  unit?: string;
}) {
  const palette = usePalette();
  const pad = { top: 12, right: 8, bottom: 8, left: 8 };
  const chartW = Math.max(1, width - pad.left - pad.right);
  const chartH = Math.max(1, height - pad.top - pad.bottom);
  const values = points.map((point) => point.tokens);
  const max = Math.max(1, ...values);
  const min = Math.min(0, ...values);
  const range = max - min || 1;
  const coords = points.map((point, index) => ({
    x:
      pad.left +
      (points.length <= 1 ? chartW / 2 : (index / (points.length - 1)) * chartW),
    y: pad.top + (1 - (point.tokens - min) / range) * chartH,
  }));
  const line = coords
    .map((coord, index) => `${index === 0 ? 'M' : 'L'} ${coord.x.toFixed(1)} ${coord.y.toFixed(1)}`)
    .join(' ');
  const area = coords.length
    ? `${line} L ${coords[coords.length - 1].x.toFixed(1)} ${(pad.top + chartH).toFixed(1)} L ${coords[0].x.toFixed(1)} ${(pad.top + chartH).toFixed(1)} Z`
    : '';
  const last = coords[coords.length - 1];

  return (
    <View>
      <Svg width={width} height={height}>
        <Defs>
          <LinearGradient id="ltTrendFill" x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0" stopColor={palette.violet} stopOpacity={0.3} />
            <Stop offset="1" stopColor={palette.violet} stopOpacity={0} />
          </LinearGradient>
        </Defs>
        {area ? <Path d={area} fill="url(#ltTrendFill)" /> : null}
        {line ? (
          <Path
            d={line}
            fill="none"
            stroke={palette.text}
            strokeWidth={2.2}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        ) : null}
        {last ? (
          <>
            <Circle cx={last.x} cy={last.y} r={7} fill={palette.text} opacity={0.12} />
            <Circle cx={last.x} cy={last.y} r={3.2} fill={palette.text} />
          </>
        ) : null}
      </Svg>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginTop: 6 }}>
        <Text style={{ color: palette.faint, fontSize: 10 }}>
          {points[0]?.date || '—'}
        </Text>
        <Text style={{ color: palette.faint, fontSize: 10, fontFamily: monoFont }}>
          {fmtTokens(max)} {unit}
        </Text>
        <Text style={{ color: palette.faint, fontSize: 10 }}>
          {points[points.length - 1]?.date || '—'}
        </Text>
      </View>
    </View>
  );
}
