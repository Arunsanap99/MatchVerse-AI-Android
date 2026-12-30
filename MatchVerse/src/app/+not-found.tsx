import { Text } from '@/components/mv/Typography';
import { COLORS } from '@/constants/mockData';
import { router } from 'expo-router';
import React, { useEffect } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

/**
 * Fallback route so malformed or legacy deep links never render a black screen on Android.
 */
export default function NotFoundScreen() {
  useEffect(() => {
    const timer = setTimeout(() => {
      router.replace('/home');
    }, 300);
    return () => clearTimeout(timer);
  }, []);

  return (
    <SafeAreaView style={styles.safe}>
      <View style={styles.card}>
        <Text style={styles.title}>Redirecting to Home…</Text>
        <Text style={styles.sub}>The link could not be matched to a screen.</Text>
        <Pressable style={styles.btn} onPress={() => router.replace('/home')}>
          <Text style={styles.btnText}>Go to Home</Text>
        </Pressable>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: COLORS.white, alignItems: 'center', justifyContent: 'center', padding: 24 },
  card: { alignItems: 'center', gap: 10 },
  title: { fontSize: 18, fontWeight: '700', color: COLORS.navy },
  sub: { fontSize: 14, color: COLORS.slateText, textAlign: 'center' },
  btn: { backgroundColor: COLORS.blue, paddingHorizontal: 20, paddingVertical: 11, borderRadius: 10, marginTop: 6 },
  btnText: { color: COLORS.white, fontSize: 14, fontWeight: '600' },
});
