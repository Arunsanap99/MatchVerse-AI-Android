import React from 'react';
import { StyleSheet, View } from 'react-native';

import { Text } from '@/components/mv/Typography';
import { letterTileStyle } from '@/providers/CompanyBrandProvider';

export function CompanyBadge({
  company,
  size = 40,
  radius = 10,
}: {
  company: string;
  size?: number;
  radius?: number;
}) {
  const tile = letterTileStyle(company);
  return (
    <View
      style={[
        styles.box,
        {
          width: size,
          height: size,
          borderRadius: radius,
          backgroundColor: tile.bg,
          borderWidth: 1,
          borderColor: tile.border,
        },
      ]}
    >
      <Text style={[styles.label, { color: tile.fg, fontSize: Math.round(size * 0.44) }]}>{tile.letter}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  box: {
    flexShrink: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  label: {
    fontWeight: '800',
    includeFontPadding: false,
  },
});
