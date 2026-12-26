import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  StyleSheet,
  View,
} from 'react-native';
import { Image } from 'expo-image';
import { CheckCircle2, Clock, QrCode, RefreshCw, ShieldAlert, X } from 'lucide-react-native';
import { Text } from '@/components/mv/Typography';
import { COLORS } from '@/constants/mockData';

export interface QrPaymentSession {
  id: string;
  qrId: string;
  imageUrl: string | null;
  amount: number;
  currency: string;
  status: 'active' | 'paid' | 'expired' | 'closed' | string;
  closeBy: number | null;
  mode: 'test' | string;
  entitlementGranted: boolean;
}

interface QrPaymentModalProps {
  visible: boolean;
  session: QrPaymentSession | null;
  busy?: boolean;
  error?: string;
  onClose: () => void;
  onRefreshStatus: () => void;
  onRegenerate: () => void;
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
  onClose,
  onRefreshStatus,
  onRegenerate,
}: QrPaymentModalProps) {
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000));

  useEffect(() => {
    if (!visible || !session?.closeBy || session.status === 'paid') return;
    setNowSec(Math.floor(Date.now() / 1000));
    const timer = setInterval(() => {
      setNowSec(Math.floor(Date.now() / 1000));
    }, 1000);
    return () => clearInterval(timer);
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
              <QrCode size={18} color="#14b8a6" />
              <Text style={styles.title}>Dynamic UPI QR</Text>
            </View>
            <Pressable onPress={onClose} accessibilityRole="button" accessibilityLabel="Close QR payment">
              <X size={20} color={COLORS.muted} />
            </Pressable>
          </View>

          <View style={styles.testBanner}>
            <ShieldAlert size={14} color="#f59e0b" />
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
                    <CheckCircle2 size={44} color="#10b981" />
                    <Text style={[styles.stateTitle, { color: '#10b981' }]}>Payment Captured (Test)</Text>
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
                    <Clock size={36} color={COLORS.muted} />
                    <Text style={styles.stateTitle}>
                      {isExpired ? 'QR Expired / Closed' : 'QR Unavailable'}
                    </Text>
                    <Text style={styles.stateSub}>
                      Regenerate a fresh single-use QR to try again.
                    </Text>
                  </View>
                )}
              </View>

              {!isPaid && session.closeBy ? (
                <View style={styles.timerRow}>
                  <Clock size={14} color={isExpired ? '#ef4444' : '#14b8a6'} />
                  <Text style={[styles.timerTxt, isExpired && { color: '#ef4444' }]}>
                    {isExpired ? 'Expired' : `Expires in ${formatCountdown(secondsLeft)}`}
                  </Text>
                </View>
              ) : null}

              <View style={styles.badge}>
                <Text style={styles.badgeTxt}>Status: {isPaid ? 'PAID' : isExpired ? 'EXPIRED' : session.status.toUpperCase()}</Text>
              </View>
            </>
          ) : (
            <View style={styles.stateBox}>
              <ActivityIndicator color="#14b8a6" />
              <Text style={styles.stateSub}>Preparing QR payment session...</Text>
            </View>
          )}

          {error ? <Text style={styles.errorTxt}>{error}</Text> : null}

          <View style={styles.actions}>
            {!isPaid && !isExpired && session ? (
              <Pressable
                style={[styles.btn, styles.primaryBtn]}
                disabled={busy}
                onPress={onRefreshStatus}
                accessibilityRole="button"
              >
                <RefreshCw size={14} color="#042f2e" />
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
                <QrCode size={14} color="#99f6e4" />
                <Text style={styles.ghostBtnTxt}>Regenerate QR</Text>
              </Pressable>
            ) : null}
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(2, 6, 23, 0.78)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 20,
  },
  card: {
    width: '100%',
    maxWidth: 380,
    backgroundColor: '#0f172a',
    borderRadius: 18,
    borderWidth: 1,
    borderColor: 'rgba(20, 184, 166, 0.28)',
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
  title: {
    fontSize: 16,
    fontWeight: '700',
    color: '#f8fafc',
  },
  testBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: 'rgba(245, 158, 11, 0.12)',
    borderRadius: 10,
    paddingVertical: 7,
    paddingHorizontal: 10,
  },
  testBannerTxt: {
    fontSize: 11,
    color: '#fcd34d',
    flex: 1,
  },
  amount: {
    fontSize: 28,
    fontWeight: '800',
    color: '#f8fafc',
    textAlign: 'center',
    marginTop: 2,
  },
  sub: {
    fontSize: 12,
    color: COLORS.muted,
    textAlign: 'center',
  },
  qrFrame: {
    height: 220,
    borderRadius: 14,
    backgroundColor: '#ffffff',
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
    color: '#0f172a',
    textAlign: 'center',
  },
  stateSub: {
    fontSize: 12,
    color: '#64748b',
    textAlign: 'center',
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
    color: '#14b8a6',
  },
  badge: {
    alignSelf: 'center',
    backgroundColor: 'rgba(20, 184, 166, 0.14)',
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 4,
  },
  badgeTxt: {
    fontSize: 11,
    fontWeight: '700',
    color: '#5eead4',
    letterSpacing: 0.4,
  },
  errorTxt: {
    fontSize: 12,
    color: '#f87171',
    textAlign: 'center',
  },
  actions: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 4,
  },
  btn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 11,
    borderRadius: 10,
  },
  primaryBtn: {
    backgroundColor: '#14b8a6',
  },
  primaryBtnTxt: {
    color: '#042f2e',
    fontSize: 13,
    fontWeight: '700',
  },
  ghostBtn: {
    borderWidth: 1,
    borderColor: 'rgba(153, 246, 228, 0.35)',
    backgroundColor: 'rgba(20, 184, 166, 0.08)',
  },
  ghostBtnTxt: {
    color: '#99f6e4',
    fontSize: 13,
    fontWeight: '600',
  },
});
