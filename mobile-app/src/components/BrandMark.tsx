import { View } from 'react-native';
import { usePalette } from '../lib/store';

/**
 * The desktop brand mark: a rounded square with three ascending bars.
 * Used in the app header and the pairing screen so the mobile shell matches
 * the PC sidebar logo.
 */
export function BrandMark({
  size = 38,
  surface,
  bars,
}: {
  size?: number;
  surface?: string;
  bars?: string;
}) {
  const palette = usePalette();
  const unit = Math.round(size * 0.6);
  const barWidth = Math.max(2, Math.round(size * 0.09));
  const gap = Math.max(2, Math.round(size * 0.07));
  const heights = [0.35, 0.58, 0.82].map((ratio) => Math.max(3, Math.round(unit * ratio)));
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: Math.round(size * 0.3),
        backgroundColor: surface ?? palette.surface2,
        borderWidth: 1,
        borderColor: palette.border,
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'flex-end',
          gap,
          height: unit,
        }}
      >
        {heights.map((height, index) => (
          <View
            key={index}
            style={{
              width: barWidth,
              height,
              borderRadius: barWidth / 2,
              backgroundColor: bars ?? palette.text,
            }}
          />
        ))}
      </View>
    </View>
  );
}
