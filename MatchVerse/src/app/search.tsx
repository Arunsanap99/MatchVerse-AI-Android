import { Text, TextInput } from '@/components/mv/Typography';
import { router } from 'expo-router';
import { ArrowLeft, Briefcase, Code2, Layers, Search } from 'lucide-react-native';
import React, { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { BottomNav } from '@/components/mv/BottomNav';
import { COLORS } from '@/constants/mockData';
import { fetchCompanies, type LiveCompany } from '@/lib/jobsData';

const QUICK_SEARCHES = ['Software Engineer', 'Product Manager', 'Data Engineer', 'Designer', 'DevOps'];

const FIELDS = [
  { name: 'Engineering', q: 'engineer', Icon: Code2 },
  { name: 'Product Design', q: 'design', Icon: Layers },
  { name: 'Product Management', q: 'product', Icon: Briefcase },
  { name: 'Remote Roles', q: '', remote: true, Icon: Search },
];

let history: string[] = [];
export default function JobSearchScreen() {
  const [query, setQuery] = useState('');
  const [companies, setCompanies] = useState<LiveCompany[]>([]);

  useEffect(() => {
    fetchCompanies({ limit: 12 })
      .then(setCompanies)
      .catch(() => setCompanies([]));
  }, []);

  const submitSearch = (text: string, remote = false) => {
    if (text.trim()) history = [...new Set([text.trim(), ...history])].slice(0, 4);
    router.push({
      pathname: '/jobs',
      params: {
        ...(text.trim() ? { q: text.trim() } : {}),
        ...(remote ? { category: 'Remote' } : {}),
      },
    });
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.searchBar}>
        <Pressable onPress={() => router.back()} hitSlop={8}>
          <ArrowLeft size={20} color={COLORS.navy} />
        </Pressable>
        <View style={styles.inputWrap}>
          <Search size={15} color={COLORS.slateText} />
          <TextInput
            style={styles.input}
            value={query}
            onChangeText={setQuery}
            placeholder="Search jobs, skills, or companies..."
            placeholderTextColor="#94A3B8"
            returnKeyType="search"
            onSubmitEditing={() => submitSearch(query)}
          />
        </View>
        <Pressable onPress={() => router.back()}>
          <Text style={styles.cancel}>Cancel</Text>
        </Pressable>
      </View>

      <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
        {history.length > 0 && (
          <View style={styles.card}>
            <Text style={styles.cardTitle}>Recent Searches</Text>
            {history.map((term) => (
              <Pressable key={term} onPress={() => submitSearch(term)}>
                <Text style={{ fontSize: 14, paddingVertical: 7, color: '#334155' }}>{term}</Text>
              </Pressable>
            ))}
          </View>
        )}
        <View style={styles.card}>
          <Text style={styles.cardTitle}>Popular Roles</Text>
          <View style={styles.tagsWrap}>
            {QUICK_SEARCHES.map((t) => (
              <Pressable key={t} style={styles.tag} onPress={() => submitSearch(t)}>
                <Text style={styles.tagText}>{t}</Text>
              </Pressable>
            ))}
          </View>
        </View>

        <View style={styles.card}>
          <Text style={styles.cardTitle}>Browse by Field</Text>
          <View style={styles.grid}>
            {FIELDS.map(({ name, q, remote, Icon }) => (
              <Pressable
                key={name}
                style={styles.fieldTile}
                onPress={() => submitSearch(q, Boolean(remote))}
              >
                <View style={styles.fieldIcon}>
                  <Icon size={16} color={COLORS.blue} />
                </View>
                <Text style={styles.fieldName} numberOfLines={1}>
                  {name}
                </Text>
              </Pressable>
            ))}
          </View>
        </View>

        {companies.length > 0 && (
          <View style={styles.card}>
            <Text style={styles.cardTitle}>Top Hiring Companies</Text>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.coRow}
            >
              {companies.map((co) => (
                <Pressable
                  key={co.id}
                  style={styles.coCard}
                  onPress={() => router.push(('/company/' + co.id) as import('expo-router').Href)}
                >
                  <View style={styles.coBadge}>
                    <Text style={styles.coLetter}>{co.name.slice(0, 1).toUpperCase()}</Text>
                  </View>
                  <Text style={styles.coName} numberOfLines={1}>
                    {co.name}
                  </Text>
                </Pressable>
              ))}
            </ScrollView>
          </View>
        )}
      </ScrollView>
      <BottomNav active="home" />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: COLORS.canvas },
  searchBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 16,
    paddingVertical: 10,
    backgroundColor: COLORS.white,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.slateBorder,
  },
  inputWrap: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: COLORS.slate,
    borderRadius: 999,
    paddingHorizontal: 12,
    height: 38,
  },
  input: { flex: 1, fontSize: 13, color: COLORS.navy },
  cancel: { fontSize: 13, fontWeight: '700', color: COLORS.blue },
  scroll: { padding: 16, gap: 12, paddingBottom: 24 },
  card: {
    backgroundColor: COLORS.white,
    borderRadius: 10,
    elevation: 1,
    shadowColor: '#0F172A',
    shadowOpacity: 0.045,
    shadowRadius: 5,
    shadowOffset: { width: 0, height: 2 },
    padding: 14,
    borderWidth: 1,
    borderColor: COLORS.slateBorder,
    gap: 10,
  },
  cardTitle: { fontSize: 14, fontWeight: '700', color: COLORS.navy },
  tagsWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  tag: {
    backgroundColor: COLORS.slate,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 999,
  },
  tagText: { fontSize: 12.5, fontWeight: '600', color: COLORS.navy },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  fieldTile: {
    width: '48%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: COLORS.canvas,
    borderWidth: 1,
    borderColor: COLORS.slateBorder,
    borderRadius: 12,
    padding: 10,
  },
  fieldIcon: {
    width: 32,
    height: 32,
    borderRadius: 9,
    backgroundColor: COLORS.blueSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  fieldName: { fontSize: 12.5, fontWeight: '700', color: COLORS.navy, flex: 1 },
  coRow: { gap: 10 },
  coCard: {
    width: 112,
    backgroundColor: COLORS.canvas,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.slateBorder,
    padding: 10,
    alignItems: 'center',
    gap: 6,
  },
  coBadge: {
    width: 36,
    height: 36,
    borderRadius: 9,
    backgroundColor: COLORS.blueSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  coLetter: { fontSize: 15, fontWeight: '800', color: COLORS.blue },
  coName: { fontSize: 12, fontWeight: '700', color: COLORS.navy },
});
