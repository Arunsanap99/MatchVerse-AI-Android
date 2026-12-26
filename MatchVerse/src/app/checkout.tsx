import React from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { ArrowLeft, ShieldCheck } from 'lucide-react-native';
import { Text } from '@/components/mv/Typography';
import { RazorpayTestCheckoutCard } from '@/components/mv/RazorpayTestCheckoutCard';
import { COLORS } from '@/constants/mockData';
import { useAuth } from '@/providers/AuthProvider';

export default function SandboxCheckoutScreen() {
  const { user } = useAuth();

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.bar}>
        <Pressable
          accessibilityLabel="Go back"
          hitSlop={12}
          onPress={() => (router.canGoBack() ? router.back() : router.replace('/profile'))}
        >
          <ArrowLeft color={COLORS.navy} />
        </Pressable>
        <Text style={styles.title}>Sandbox Checkout</Text>
        <ShieldCheck color={COLORS.teal} />
      </View>

      <ScrollView contentContainerStyle={styles.body}>
        {user ? (
          <RazorpayTestCheckoutCard />
        ) : (
          <View style={styles.card}>
            <Text style={styles.heading}>Sign in required</Text>
            <Text style={styles.sub}>
              Sign in with the dedicated Razorpay reviewer account to inspect the Test Mode
              checkout flow.
            </Text>
            <Pressable style={styles.btn} onPress={() => router.push('/auth')}>
              <Text style={styles.btnTxt}>Sign In</Text>
            </Pressable>
          </View>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: {
    flex: 1,
    backgroundColor: COLORS.canvas,
  },
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 12,
    backgroundColor: COLORS.white,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.slateBorder,
  },
  title: {
    flex: 1,
    fontSize: 17,
    fontWeight: '700',
    color: COLORS.navy,
  },
  body: {
    padding: 16,
    gap: 14,
  },
  card: {
    backgroundColor: COLORS.white,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: COLORS.slateBorder,
    padding: 18,
    gap: 10,
  },
  heading: {
    fontSize: 16,
    fontWeight: '700',
    color: COLORS.navy,
  },
  sub: {
    fontSize: 13,
    color: COLORS.slateText,
  },
  btn: {
    alignSelf: 'flex-start',
    backgroundColor: COLORS.blue,
    borderRadius: 10,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  btnTxt: {
    color: COLORS.white,
    fontWeight: '700',
    fontSize: 13,
  },
});
