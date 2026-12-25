import { Text } from '@/components/mv/Typography';
import React from 'react';
import { StyleSheet, View } from 'react-native';

import { COLORS, type CompanyKey } from '@/constants/mockData';

const BADGE_STYLE: Record<CompanyKey, { bg: string; fg: string; label: string; border?: string }> = {
  google: { bg: '#FFFFFF', fg: '#2563EB', label: 'G', border: '#E2E8F0' },
  stripe: { bg: '#4F46E5', fg: '#FFFFFF', label: 'S' },
  airbnb: { bg: '#F43F5E', fg: '#FFFFFF', label: 'A' },
  notion: { bg: '#0F172A', fg: '#FFFFFF', label: 'N' },
  linear: { bg: '#1E293B', fg: '#FFFFFF', label: 'L' },
  dropbox: { bg: '#2563EB', fg: '#FFFFFF', label: 'D' },
};

export function CompanyBadge({
  company,
  size = 40,
  radius = 10,
}: {
  company: CompanyKey;
  size?: number;
  radius?: number;
}) {
  const cfg = BADGE_STYLE[company];
  return (
    <View
      style={[
        styles.box,
        {
          width: size,
          height: size,
          borderRadius: radius,
          backgroundColor: cfg.bg,
          borderWidth: cfg.border ? 1 : 0,
          borderColor: cfg.border,
        },
      ]}
    >
      <Text style={[styles.label, { color: cfg.fg, fontSize: Math.round(size * 0.48) }]}>{cfg.label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  box: {
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: COLORS.navy,
    shadowOpacity: 0.04,
    shadowOffset: { width: 0, height: 1 },
    shadowRadius: 2,
    elevation: 1,
  },
  label: {
    fontWeight: '800',
  },
});
