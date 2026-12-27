import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  StyleSheet,
  View,
} from 'react-native';
import { Image } from 'expo-image';
import {
  CheckCircle2,
  Clock,
  CreditCard,
  QrCode,
  RefreshCw,
  ShieldAlert,
  X,
} from 'lucide-react-native';
import { Text } from '@/components/mv/Typography';
import { COLORS } from '@/constants/mockData';

export interface QrPaymentSession {
  id: string;
  qrId: string;
  imageUrl: string | null;
  amount: number;
  currency: string;
  status: 'active' | 'paid' | 'expired' | 'closed' | 'error' | string;
  closeBy: number | null;
  mode: 'test' | string;
  entitlementGranted: boolean;
}

interface QrPaymentModalProps {
  visible: boolean;
  session: QrPaymentSession | null;
  busy?: boolean;
  error?: string;
  fallbackAvailable?: boolean;
  onClose: () => void;
  onRefreshStatus: () => void;
  onRegenerate: () => void;
  onFallbackCheckout?: () => void;
}

function formatCountdown(secondsLeft: number): string {
  const safe = Math.max(0, Math.floor(secondsLeft));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function QrPaymentModal({
  visible,
  session,
  busy = false,
  error = '',
  fallbackAvailable = false,
  onClose,
  onRefreshStatus,
  onRegenerate,
  onFallbackCheckout,
}: QrPaymentModalProps) {
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000));

  useEffect(() => {
    if (!visible || !session?.closeBy || session.status === 'paid') return;
    const first=setTimeout(()=>setNowSec(Math.floor(Date.now() / 1000)),0);
    const timer = setInterval(() => {
      setNowSec(Math.floor(Date.now() / 1000));
    }, 1000);
    return () => {clearTimeout(first);clearInterval(timer)};
  }, [visible, session?.closeBy, session?.status]);

  const secondsLeft = session?.closeBy ? session.closeBy - nowSec : 0;
  const isExpired =
    session?.status === 'expired' ||
    session?.status === 'closed' ||
    Boolean(session?.closeBy && secondsLeft <= 0 && session.status !== 'paid');
  const isPaid = session?.status === 'paid';
  const amountInr = session ? (session.amount / 100).toFixed(2) : '0.00';

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={styles.card}>
          <View style={styles.header}>
            <View style={styles.titleRow}>
              <View style={styles.iconPill}>
                <QrCode size={18} color={COLORS.teal} />
              </View>
              <Text style={styles.title}>Dynamic UPI QR</Text>
            </View>
            <Pressable
              onPress={onClose}
              hitSlop={10}
              accessibilityRole="button"
              accessibilityLabel="Close QR payment"
            >
              <X size={20} color={COLORS.slateDark} />
            </Pressable>
          </View>

          <View style={styles.testBanner}>
            <ShieldAlert size={14} color={COLORS.amberText} />
            <Text style={styles.testBannerTxt}>
              Test Mode only · Live payments & monetization are disabled
            </Text>
          </View>

          {session ? (
            <>
              <Text style={styles.amount}>₹{amountInr}</Text>
              <Text style={styles.sub}>Single-use fixed-amount QR · {session.qrId}</Text>

              <View style={styles.qrFrame}>
                {isPaid ? (
                  <View style={styles.stateBox}>
                    <CheckCircle2 size={44} color={COLORS.greenText} />
                    <Text style={[styles.stateTitle, { color: COLORS.greenText }]}>
                      Payment Captured (Test)
                    </Text>
                    <Text style={styles.stateSub}>No production entitlement granted.</Text>
                  </View>
                ) : session.imageUrl && !isExpired ? (
                  <Image
                    source={{ uri: session.imageUrl }}
                    style={styles.qrImage}
                    contentFit="contain"
                    accessibilityLabel="Razorpay UPI QR code"
                  />
                ) : (
                  <View style={styles.stateBox}>
                    <Clock size={36} color={COLORS.slateText} />
                    <Text style={styles.stateTitle}>
                      {isExpired ? 'QR Expired / Closed' : 'QR Unavailable'}
                    </Text>
                    <Text style={styles.stateSub}>
                      Regenerate a fresh QR or use standard Razorpay Checkout.
                    </Text>
                  </View>
                )}
              </View>

              {!isPaid && session.closeBy ? (
                <View style={styles.timerRow}>
                  <Clock size={14} color={isExpired ? COLORS.redText : COLORS.blue} />
                  <Text style={[styles.timerTxt, isExpired && { color: COLORS.redText }]}>
                    {isExpired ? 'Expired' : `Expires in ${formatCountdown(secondsLeft)}`}
                  </Text>
                </View>
              ) : null}

              <View style={[styles.badge, isPaid && { backgroundColor: COLORS.greenBg }]}>
                <Text style={[styles.badgeTxt, isPaid && { color: COLORS.greenText }]}>
                  Status: {isPaid ? 'PAID' : isExpired ? 'EXPIRED' : session.status.toUpperCase()}
                </Text>
              </View>
            </>
          ) : error ? (
            <View style={styles.errorBox}>
              <ShieldAlert size={28} color={COLORS.redText} />
              <Text style={styles.errorBoxTitle}>QR Generation Unavailable</Text>
              <Text style={styles.errorTxt}>{error}</Text>
            </View>
          ) : (
            <View style={styles.stateBox}>
              <ActivityIndicator color={COLORS.blue} />
              <Text style={styles.stateSub}>Generating Razorpay UPI QR...</Text>
            </View>
          )}

          {session && error ? <Text style={styles.errorTxt}>{error}</Text> : null}

          <View style={styles.actions}>
            {!isPaid && !isExpired && session ? (
              <Pressable
                style={[styles.btn, styles.primaryBtn]}
                disabled={busy}
                onPress={onRefreshStatus}
                accessibilityRole="button"
              >
                <RefreshCw size={14} color={COLORS.white} />
                <Text style={styles.primaryBtnTxt}>{busy ? 'Checking...' : 'Check Status'}</Text>
              </Pressable>
            ) : null}
            {!isPaid && session ? (
              <Pressable
                style={[styles.btn, styles.ghostBtn]}
                disabled={busy}
                onPress={onRegenerate}
                accessibilityRole="button"
              >
                <QrCode size={14} color={COLORS.blue} />
                <Text style={styles.ghostBtnTxt}>Regenerate QR</Text>
              </Pressable>
            ) : null}
          </View>

          {!isPaid && (fallbackAvailable || Boolean(error)) && onFallbackCheckout ? (
            <Pressable
              style={[styles.btn, styles.fallbackBtn]}
              disabled={busy}
              onPress={onFallbackCheckout}
              accessibilityRole="button"
            >
              <CreditCard size={14} color={COLORS.white} />
              <Text style={styles.primaryBtnTxt}>Use Standard Razorpay Checkout (Fallback)</Text>
            </Pressable>
          ) : null}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.55)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 20,
  },
  card: {
    width: '100%',
    maxWidth: 380,
    backgroundColor: COLORS.white,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: COLORS.slateBorder,
    padding: 18,
    gap: 12,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  iconPill: {
    width: 32,
    height: 32,
    borderRadius: 8,
    backgroundColor: '#CCFBF1',
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: {
    fontSize: 16,
    fontWeight: '700',
    color: COLORS.navy,
  },
  testBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: COLORS.amberBg,
    borderRadius: 10,
    paddingVertical: 8,
    paddingHorizontal: 10,
  },
  testBannerTxt: {
    fontSize: 11,
    fontWeight: '600',
    color: COLORS.amberText,
    flex: 1,
  },
  amount: {
    fontSize: 28,
    fontWeight: '800',
    color: COLORS.navy,
    textAlign: 'center',
    marginTop: 2,
  },
  sub: {
    fontSize: 12,
    color: COLORS.slateText,
    textAlign: 'center',
  },
  qrFrame: {
    height: 220,
    borderRadius: 14,
    backgroundColor: COLORS.canvas,
    borderWidth: 1,
    borderColor: COLORS.slateBorder,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
    padding: 12,
  },
  qrImage: {
    width: 196,
    height: 196,
  },
  stateBox: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    padding: 16,
  },
  stateTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: COLORS.navy,
    textAlign: 'center',
  },
  stateSub: {
    fontSize: 12,
    color: COLORS.slateText,
    textAlign: 'center',
  },
  errorBox: {
    alignItems: 'center',
    gap: 8,
    backgroundColor: COLORS.redBg,
    borderRadius: 12,
    padding: 16,
  },
  errorBoxTitle: {
    fontSize: 14,
    fontWeight: '700',
    color: COLORS.redText,
  },
  timerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  timerTxt: {
    fontSize: 13,
    fontWeight: '600',
    color: COLORS.blue,
  },
  badge: {
    alignSelf: 'center',
    backgroundColor: COLORS.blueSoft,
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 4,
  },
  badgeTxt: {
    fontSize: 11,
    fontWeight: '700',
    color: COLORS.blue,
    letterSpacing: 0.4,
  },
  errorTxt: {
    fontSize: 12,
    color: COLORS.redText,
    textAlign: 'center',
  },
  actions: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 2,
  },
  btn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 11,
    paddingHorizontal: 12,
    borderRadius: 10,
  },
  primaryBtn: {
    flex: 1,
    backgroundColor: COLORS.blue,
  },
  primaryBtnTxt: {
    color: COLORS.white,
    fontSize: 13,
    fontWeight: '700',
  },
  ghostBtn: {
    flex: 1,
    borderWidth: 1,
    borderColor: COLORS.blueBorder,
    backgroundColor: COLORS.blueSoft,
  },
  ghostBtnTxt: {
    color: COLORS.blue,
    fontSize: 13,
    fontWeight: '600',
  },
  fallbackBtn: {
    backgroundColor: COLORS.navy,
  },
});
