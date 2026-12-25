import {Contact} from '@/components/mv/Contact';
import { Text, TextInput } from '@/components/mv/Typography';
import SupportPanel from '@/components/mv/SupportPanel';
import { useLocalSearchParams, router } from 'expo-router';
import {
  Briefcase,
  ChevronDown,
  ChevronRight,
  FileText,
  Search,
  Shield,
  Sparkles,
} from 'lucide-react-native';
import React, { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { BackHeader } from '@/components/mv/AppHeader';

import { COLORS, FAQS, VERSION } from '@/constants/mockData';

const TOPICS = [
  { label: 'Job Matching &\nScore', Icon: Sparkles },
  { label: 'Resume Parsing\n& Skills', Icon: FileText },
  { label: 'Applications &\nOffers', Icon: Briefcase },
  { label: 'Account &\nPrivacy', Icon: Shield },
];

export default function HelpCenterScreen() {
  const { jobId,ticket } = useLocalSearchParams();
  const [query, setQuery] = useState('');
  const [openIdx, setOpenIdx] = useState<number | null>(null);

  const q = query.trim().toLowerCase();
  const [support, openSupport] = useState(ticket==='1');
  const visibleFaqs = !q
    ? FAQS
    : FAQS.filter((f) => f.q.toLowerCase().includes(q) || f.a.toLowerCase().includes(q));

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <BackHeader title="Help & Support" />

      <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
        {jobId && (
          <View style={styles.card}>
            <SupportPanel />
          </View>
        )}
        <Pressable style={{padding:14,backgroundColor:COLORS.blueSoft,borderRadius:14,marginBottom:12}} onPress={()=>router.push('/matchy' as never)}><Text style={{color:COLORS.blue,fontWeight:'700'}}>Ask Matchy AI</Text></Pressable>
        <View style={styles.searchBox}>
          <Search size={15} color={COLORS.slateText} />
          <TextInput
            style={styles.input}
            value={query}
            onChangeText={(v) => {
              setQuery(v);
              setOpenIdx(null);
            }}
            placeholder="Search FAQs, guides, and topics..."
            placeholderTextColor="#94A3B8"
          />
        </View>

        <View style={styles.card}>
          <Text style={styles.cardTitle}>Browse Help Topics</Text>
          <View style={styles.grid}>
            {TOPICS.map(({ label, Icon }) => (
              <Pressable key={label} style={styles.tile} onPress={() => setQuery(label.split(/\s/)[0])}>
                <Icon size={17} color={COLORS.blue} />
                <Text style={styles.tileText}>{label}</Text>
              </Pressable>
            ))}
          </View>
        </View>

        <View style={styles.card}>
          <Text style={styles.cardTitle}>Frequently Asked Questions</Text>
          {!visibleFaqs.length && <Text>No answers found. Try a different term.</Text>}
          {visibleFaqs.map((faq, idx) => {
            const open = openIdx === idx;
            return (
              <Pressable
                key={faq.q}
                style={[styles.faqRow, idx > 0 && styles.borderTop]}
                onPress={() => setOpenIdx(open ? null : idx)}
              >
                <View style={styles.faqHeader}>
                  <Text style={styles.faqQ}>{faq.q}</Text>
                  {open ? (
                    <ChevronDown size={16} color={COLORS.blue} />
                  ) : (
                    <ChevronRight size={16} color={COLORS.slateText} />
                  )}
                </View>
                {open && <Text style={styles.faqA}>{faq.a}</Text>}
              </Pressable>
            );
          })}
        </View>

        {!jobId && (
          <View style={styles.supportCard}>
            <Text style={styles.cardTitle}>Need Assistance?</Text>
            <Text style={styles.faqA}>Send a question or report a problem to MatchVerse Support.</Text>
            <Pressable
              style={{ backgroundColor: COLORS.blue, borderRadius: 8, padding: 12, alignItems: 'center' }}
              onPress={() => openSupport(!support)}
            >
              <Text style={{ fontWeight: '700', color: 'white' }}>
                {support ? 'Close requests' : 'Submit a Ticket / My Requests'}
              </Text>
            </Pressable>
            {support && <SupportPanel />}
          </View>
        )}
        <Pressable onPress={() => router.push('/legal')}>
          <Text style={styles.footer}>MatchVerse Support • {VERSION} • Terms & Privacy</Text>
        </Pressable>
        <Contact topic="help" />
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: COLORS.canvas },
  scroll: { padding: 16, gap: 12, paddingBottom: 32 },
  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: COLORS.white,
    borderWidth: 1,
    borderColor: COLORS.slateBorder,
    borderRadius: 8,
    paddingHorizontal: 12,
    height: 42,
  },
  input: { flex: 1, fontSize: 13, color: COLORS.navy },
  card: {
    backgroundColor: COLORS.white,
    borderRadius: 10,
    elevation: 1,
    shadowColor: '#0F172A',
    shadowOpacity: 0.045,
    shadowRadius: 5,
    shadowOffset: { width: 0, height: 2 },
    borderWidth: 1,
    borderColor: COLORS.slateBorder,
    padding: 14,
    gap: 10,
  },
  cardTitle: { fontSize: 13.5, fontWeight: '700', color: COLORS.navy },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  tile: {
    width: '48%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: COLORS.canvas,
    borderRadius: 12,
    padding: 12,
    borderWidth: 1,
    borderColor: COLORS.slateBorder,
  },
  tileText: { flex: 1, fontSize: 11.5, fontWeight: '700', color: COLORS.navy },
  faqRow: { paddingVertical: 10 },
  borderTop: { borderTopWidth: 1, borderTopColor: COLORS.slate },
  faqHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  faqQ: { flex: 1, fontSize: 12.5, fontWeight: '700', color: COLORS.navy },
  faqA: { fontSize: 12, color: COLORS.slateDark, lineHeight: 18, marginTop: 6 },
  supportCard: {
    backgroundColor: COLORS.blueSoft,
    borderRadius: 10,
    elevation: 1,
    shadowColor: '#0F172A',
    shadowOpacity: 0.045,
    shadowRadius: 5,
    shadowOffset: { width: 0, height: 2 },
    borderWidth: 1,
    borderColor: COLORS.blueBorder,
    padding: 14,
    gap: 8,
  },
  supportSub: { fontSize: 12, color: COLORS.slateDark },
  btnsRow: { flexDirection: 'row', gap: 10, marginTop: 4 },
  footer: { textAlign: 'center', fontSize: 11.5, color: '#94A3B8', marginTop: 4 },
});
