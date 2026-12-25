import { Text } from '@/components/mv/Typography';
import React from 'react';
import { StyleSheet, View } from 'react-native';
import Svg, { Defs, LinearGradient, Path, Stop } from 'react-native-svg';

import { COLORS } from '@/constants/mockData';

interface BrandLogoProps {
  size?: number;
  withWordmark?: boolean;
  badge?: boolean;
  subtitle?: string;
}

export function BrandLogo({ size = 28, withWordmark = false, badge = false, subtitle }: BrandLogoProps) {
  const id = 'brand' + React.useId().replace(/[^a-z0-9]/gi, '');
  const emblem = (
    <Svg width={size} height={size * 0.78} viewBox="0 0 66 50" fill="none">
      <Defs>
        <LinearGradient id={id} x1="0%" x2="100%" y1="85%" y2="20%">
          <Stop offset="0" stopColor="#2855D6" />
          <Stop offset=".52" stopColor="#268CC5" />
          <Stop offset="1" stopColor="#31CDB1" />
        </LinearGradient>
      </Defs>
      <Path
        d="M16.7 11.8 6.1 41.2c-1.9 5.9 6.1 8.3 8.3 2.7L22.3 23M49.3 11.8l10.6 29.4c1.9 5.9-6.1 8.3-8.3 2.7L43.7 23"
        stroke={'url(#' + id + ')'}
        strokeWidth={4.8}
        strokeLinejoin="round"
        strokeLinecap="round"
      />
      <Path
        d="M16.7 11.8 19 6a4.55 4.55 0 0 1 8.5 0L33 19.5 38.5 6a4.55 4.55 0 0 1 8.5 0l2.3 5.8L37.1 41.7a4.4 4.4 0 0 1-8.2 0Z"
        stroke={'url(#' + id + ')'}
        strokeWidth={4.8}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
  if (badge) {
    return (
      <View style={styles.badgeWrap}>
        <View style={styles.emblemBox}>{emblem}</View>
        {withWordmark && <Text style={styles.badgeWordmark}>MatchVerse</Text>}
        {subtitle ? <Text style={styles.subtitle}>{subtitle}</Text> : null}
      </View>
    );
  }

  return (
    <View style={styles.row}>
      {emblem}
      {withWordmark && (
        <Text style={[styles.wordmark, { fontSize: size >= 30 ? 22 : 18 }]}>MatchVerse</Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  wordmark: {
    fontSize: 18,
    fontWeight: '800',
    color: COLORS.navy,
    letterSpacing: -0.3,
  },
  badgeWrap: {
    alignItems: 'center',
  },
  emblemBox: {
    width: 114,
    height: 114,
    borderRadius: 25,
    backgroundColor: COLORS.blueSoft,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: '#DBEAFE',
    marginBottom: 22,
  },
  badgeWordmark: {
    fontSize: 34,
    fontWeight: '800',
    color: COLORS.navy,
    letterSpacing: -0.5,
  },
  subtitle: {
    fontSize: 16,
    color: COLORS.slateDark,
    marginTop: 6,
    fontWeight: '500',
  },
});
