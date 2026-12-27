import React from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { BackHeader } from '@/components/mv/AppHeader';
import { Text } from '@/components/mv/Typography';
import { UpdateCard } from '@/components/mv/UpdateCard';
import { COLORS } from '@/constants/mockData';

export default function AppUpdateScreen() {
  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <BackHeader title="App Updates" />
      <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
        <UpdateCard />
        <View style={styles.note}>
          <Text style={styles.noteTitle}>Safe &amp; Verified Updates</Text>
          <Text style={styles.noteBody}>
            Every MatchVerse APK is cryptographically verified via SHA-256 checksum before Android prompts you to install.
            If push notifications are disabled, you can always check here in Settings.
          </Text>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: COLORS.canvas },
  scroll: { padding: 16, gap: 14, paddingBottom: 32 },
  note: {
    backgroundColor: COLORS.white,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: COLORS.slateBorder,
    padding: 14,
    gap: 6,
  },
  noteTitle: { fontSize: 14, fontWeight: '700', color: COLORS.navy },
  noteBody: { fontSize: 13, lineHeight: 19, color: COLORS.slateText },
});
