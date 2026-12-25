import { Text } from '@/components/mv/Typography';
import { router, useLocalSearchParams } from 'expo-router';
import { Search, SlidersHorizontal, X } from 'lucide-react-native';
import React, { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { BrandHeader } from '@/components/mv/AppHeader';
import { BottomNav } from '@/components/mv/BottomNav';
import { PrimaryButton } from '@/components/mv/Primitives';
import { COLORS } from '@/constants/mockData';

export default function NoResultsStateScreen() {
  const { q } = useLocalSearchParams<{ q?: string }>();
  const [filters, setFilters] = useState(q ? [q] : []);

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <BrandHeader showAvatar />
      <View style={styles.searchWrap}>
        <Pressable style={styles.searchBox} onPress={() => router.push('/search')}>
          <Search size={16} color={COLORS.slateText} />
          <Text style={styles.searchQuery}>{q || 'Search jobs'}</Text>
        </Pressable>
        <Pressable style={styles.filterBtn} onPress={() => router.push('/filters')}>
          <SlidersHorizontal size={18} color={COLORS.navy} />
        </Pressable>
      </View>

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={{ flexGrow: 0, flexShrink: 0, minHeight: 56 }}
        contentContainerStyle={styles.catRow}
      >
        {['For You', 'Design & Product', 'AI & Engineering', 'Remote'].map((c, i) => (
          <Pressable
            onPress={() =>
              router.replace({
                pathname: '/matches',
                params: i === 3 ? { remote: 'true' } : i ? { q: i === 1 ? 'design' : 'engineer' } : {},
              })
            }
            key={c}
            style={[styles.catPill, i === 0 && styles.catPillActive]}
          >
            <Text style={[styles.catText, i === 0 && styles.catTextActive]}>{c}</Text>
          </Pressable>
        ))}
      </ScrollView>

      <View style={styles.center}>
        <View style={styles.iconCircle}>
          <Search size={34} color={COLORS.blue} strokeWidth={2} />
        </View>
        <Text style={styles.heading}>No exact matches found</Text>
        <Text style={styles.sub}>No open roles match all your active filters. Try removing a filter.</Text>

        <View style={styles.chipsWrap}>
          {filters.map((f) => (
            <Pressable key={f} style={styles.filterChip} onPress={() => router.replace('/matches')}>
              <Text style={styles.filterChipText}>{f}</Text>
              <X size={13} color={COLORS.slateDark} />
            </Pressable>
          ))}
        </View>

        <View style={styles.btns}>
          <PrimaryButton
            title="Reset All Filters"
            onPress={() => {
              setFilters([]);
              router.replace('/matches');
            }}
          />
          <PrimaryButton
            title="Adjust Job Preferences"
            variant="outline"
            onPress={() => router.push('/preferences')}
          />
        </View>
      </View>
      <BottomNav active="matches" />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: COLORS.white },
  searchWrap: { flexDirection: 'row', gap: 10, paddingHorizontal: 16, paddingTop: 12 },
  searchBox: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: COLORS.slate,
    borderRadius: 8,
    paddingHorizontal: 12,
    height: 40,
  },
  searchQuery: { fontSize: 13, color: COLORS.navy, fontWeight: '600' },
  filterBtn: {
    width: 40,
    height: 40,
    borderRadius: 8,
    backgroundColor: COLORS.slate,
    alignItems: 'center',
    justifyContent: 'center',
  },
  catRow: { gap: 8, paddingHorizontal: 16, paddingVertical: 12 },
  catPill: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: COLORS.slate,
  },
  catPillActive: { backgroundColor: COLORS.navy },
  catText: { fontSize: 12, fontWeight: '600', color: COLORS.slateDark },
  catTextActive: { color: COLORS.white },
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 28,
  },
  iconCircle: {
    width: 82,
    height: 82,
    borderRadius: 41,
    backgroundColor: COLORS.blueSoft,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 18,
  },
  heading: { fontSize: 20, fontWeight: '700', color: COLORS.navy, textAlign: 'center' },
  sub: {
    fontSize: 13,
    color: COLORS.slateText,
    textAlign: 'center',
    lineHeight: 19,
    marginTop: 8,
    marginBottom: 16,
  },
  chipsWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 20 },
  filterChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: COLORS.slate,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
  },
  filterChipText: { fontSize: 12, fontWeight: '600', color: COLORS.navy },
  btns: { width: '100%', gap: 10 },
});
