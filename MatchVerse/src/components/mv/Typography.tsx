import React from 'react';
import {
  Text as Label,
  TextInput as Input,
  StyleSheet,
  type TextProps,
  type TextInputProps,
  type StyleProp,
  type TextStyle,
} from 'react-native';
function face(style: StyleProp<TextStyle>) {
  const flat = StyleSheet.flatten(style);
  const weight = flat?.fontWeight === 'bold' ? 700 : Number(flat?.fontWeight) || 400;
  const family = weight >= 700 ? 'MV700' : weight >= 600 ? 'MV600' : weight >= 500 ? 'MV500' : 'MV400';
  return { fontFamily: family, fontWeight: 'normal' as const, includeFontPadding: false };
}
export function Text({ style, ...props }: TextProps) {
  return <Label {...props} style={[style, face(style)]} />;
}
export const TextInput = React.forwardRef<React.ComponentRef<typeof Input>, TextInputProps>(function Field(
  { style, placeholderTextColor = '#94A3B8', ...props },
  ref,
) {
  return (
    <Input
      ref={ref}
      placeholderTextColor={placeholderTextColor}
      {...props}
      style={[style, face(style)]}
    />
  );
});
