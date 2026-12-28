import React from 'react';
import { StyleSheet, View } from 'react-native';

import { localizeSalary } from '@/lib/salaryFormat';
import { useFxRates } from '@/providers/FxRatesProvider';
import { Text } from './Typography';

export function SalaryLabel({
  value,
  country,
  location,
  showDetails = false,
}: {
  value?: string | null;
  country?: string | null;
  location?: string | null;
  showDetails?: boolean;
}) {
  const fx = useFxRates();
  const localized = localizeSalary(value, fx, { country, location });
  if (!localized) return null;

  if (!showDetails) {
    return (
      <Text style={styles.compact} numberOfLines={1}>
        {localized.display}
      </Text>
    );
  }

  return (
    <View style={styles.detailWrap}>
      <Text style={styles.detailPrimary}>{localized.display}</Text>
      {localized.isConverted && (
        <Text style={styles.detailMeta}>
          Original: {localized.originalFormatted}
          {localized.rateDate ? ` · Approx. INR conversion (${localized.rateDate})` : ' · Approximate INR conversion'}
        </Text>
      )}
      {!localized.isConverted && localized.missingRate && (
        <Text style={styles.detailMeta}>
          Original employer pay ({localized.currency}). INR conversion unavailable offline.
        </Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  compact: {
    color: '#007A75',
    fontSize: 13,
    fontWeight: '700',
    lineHeight: 18,
    fontVariant: ['tabular-nums'],
  },
  detailWrap: {
    gap: 2,
  },
  detailPrimary: {
    color: '#007A75',
    fontSize: 15,
    fontWeight: '700',
    lineHeight: 20,
    fontVariant: ['tabular-nums'],
  },
  detailMeta: {
    color: '#64748B',
    fontSize: 11.5,
    lineHeight: 16,
  },
});
