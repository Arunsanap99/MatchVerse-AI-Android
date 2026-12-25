import {Contact} from '@/components/mv/Contact';
import { Text } from '@/components/mv/Typography';
import { router } from 'expo-router';
import { Check, FileText } from 'lucide-react-native';
import React, { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { BackHeader } from '@/components/mv/AppHeader';
import { PrimaryButton, StickyFooter } from '@/components/mv/Primitives';
import { COLORS } from '@/constants/mockData';

export default function TermsPrivacyScreen() {
  const [tab, setTab] = useState<'terms' | 'privacy'>('terms');

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <BackHeader title="Terms & Privacy" />

      <View style={styles.toggleWrap}>
        <View style={styles.toggle}>
          <Pressable
            style={[styles.toggleBtn, tab === 'terms' && styles.toggleActive]}
            onPress={() => setTab('terms')}
          >
            <Text style={[styles.toggleText, tab === 'terms' && styles.toggleTextActive]}>
              Terms of Service
            </Text>
          </Pressable>
          <Pressable
            style={[styles.toggleBtn, tab === 'privacy' && styles.toggleActive]}
            onPress={() => setTab('privacy')}
          >
            <Text style={[styles.toggleText, tab === 'privacy' && styles.toggleTextActive]}>
              Privacy Policy
            </Text>
          </Pressable>
        </View>
        <Text style={styles.updated}>Draft pending review</Text>
      </View>

      <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
        <View style={styles.summaryCard}>
          <View style={styles.sumHeader}>
            <FileText size={15} color={COLORS.blue} />
            <Text style={styles.sumTitle}>Quick Summary</Text>
          </View>
          {[
            'Submit your resume on the employer site',
            'Recruiter messaging is unavailable',
            'Manage uploaded documents in Profile',
          ].map((b) => (
            <View key={b} style={styles.checkRow}>
              <Check size={13} color={COLORS.blue} strokeWidth={3} />
              <Text style={styles.sumText}>{b}</Text>
            </View>
          ))}
        </View>

        <View style={styles.card}>
          {(tab === 'terms'
            ? [
                {
                  t: '1. Acceptance of Terms',
                  b: 'By using MatchVerse, you agree to these terms governing career matching and account access.',
                },
                {
                  t: '2. AI Matching & Resume Data',
                  b: 'Uploaded resumes are parsed to extract skills and calculate job match scores. ',
                },
                {
                  t: '3. Account Security',
                  b: 'Keep your login credentials confidential.',
                },
                {
                  t: '4. Data Deletion Rights',
                  b: 'You can remove resumes in Profile. Self-service account deletion is unavailable.',
                },
              ]
            : [
                {
                  t: '1. Data We Collect',
                  b: 'We collect your account details, uploaded resume, job preferences, and application activity solely to power AI job matching.',
                },
                {
                  t: '2. How Your Resume Is Used',
                  b: 'Matching uses extracted skills. With your permission, selected skill lines or interview context may be sent to Google or Groq.',
                },
                {
                  t: '3. Storage & Encryption',
                  b: 'Your profile and documents are protected using industry-standard encryption in transit and at rest.',
                },
                {
                  t: '4. Your Privacy Controls',
                  b: 'Edit your profile and manage notification preferences under Settings.',
                },
              ]
          ).map((sec, i) => (
            <View key={sec.t} style={[styles.section, i > 0 && styles.borderTop]}>
              <Text style={styles.secTitle}>{sec.t}</Text>
              <Text style={styles.secBody}>{sec.b}</Text>
            </View>
          ))}
        </View>
        <Contact topic="legal" />
      </ScrollView>

      <StickyFooter>
        <PrimaryButton title="I Understand" onPress={() => router.back()} />
      </StickyFooter>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: COLORS.canvas },
  toggleWrap: { backgroundColor: COLORS.white, padding: 16, paddingBottom: 12, gap: 8 },
  toggle: {
    flexDirection: 'row',
    backgroundColor: COLORS.slate,
    padding: 4,
    borderRadius: 999,
  },
  toggleBtn: { flex: 1, paddingVertical: 8, borderRadius: 999, alignItems: 'center' },
  toggleActive: { backgroundColor: COLORS.navy },
  toggleText: { fontSize: 12.5, fontWeight: '700', color: COLORS.slateDark },
  toggleTextActive: { color: COLORS.white },
  updated: { fontSize: 11, color: COLORS.slateText, textAlign: 'center' },
  scroll: { padding: 16, gap: 12, paddingBottom: 24 },
  summaryCard: {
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
    gap: 7,
  },
  sumHeader: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  sumTitle: { fontSize: 13.5, fontWeight: '800', color: COLORS.navy },
  checkRow: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  sumText: { fontSize: 12.5, color: COLORS.navy, fontWeight: '500' },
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
  },
  section: { paddingVertical: 10, gap: 4 },
  borderTop: { borderTopWidth: 1, borderTopColor: COLORS.slate },
  secTitle: { fontSize: 13.5, fontWeight: '800', color: COLORS.navy },
  secBody: { fontSize: 12.5, color: COLORS.slateDark, lineHeight: 19 },
});
