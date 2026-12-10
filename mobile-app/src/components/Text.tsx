import { Text as RNText, StyleSheet, type TextProps } from 'react-native';
import { useAppearance } from '../lib/store';
import { fontFamilyFor, fontScaleFor } from '../lib/theme';

/**
 * Single typography entry point for the app. Screens keep their own font
 * sizes; the appearance setting multiplies them and supplies the family, so
 * the whole phone UI follows one switch without touching every StyleSheet.
 */
export function Text({ style, ...rest }: TextProps) {
  const appearance = useAppearance();
  const flat = StyleSheet.flatten(style) as
    | { fontSize?: number; lineHeight?: number; fontFamily?: string; fontWeight?: string | number }
    | undefined;
  const scale = fontScaleFor(appearance.size);
  const family = flat?.fontFamily ?? fontFamilyFor(appearance, flat?.fontWeight);
  const fontSize = typeof flat?.fontSize === 'number' ? flat.fontSize * scale : undefined;
  const lineHeight =
    typeof flat?.lineHeight === 'number' ? Math.round(flat.lineHeight * scale) : undefined;
  return (
    <RNText
      {...rest}
      style={[
        style,
        family ? { fontFamily: family } : null,
        fontSize ? { fontSize } : null,
        lineHeight ? { lineHeight } : null,
      ]}
    />
  );
}
