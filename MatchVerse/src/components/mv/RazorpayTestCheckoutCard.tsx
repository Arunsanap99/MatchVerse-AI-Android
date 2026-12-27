import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';
import { CreditCard, QrCode, RefreshCw, ShieldAlert } from 'lucide-react-native';
import { Text } from '@/components/mv/Typography';
import { QrPaymentModal, type QrPaymentSession } from '@/components/mv/QrPaymentModal';
import { COLORS } from '@/constants/mockData';
import { base } from '@/lib/adminNative';
import { getAccessToken } from '@/lib/supabase';

async function razorpayRequest(path: string, method: 'GET' | 'POST' = 'GET', body?: Record<string, unknown>) {
  const token = await getAccessToken();
  if (!token) throw Error('Session expired. Sign in again.');
  const res = await fetch(`${base}/api/v1/razorpay/${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw Error(typeof data.error === 'string' ? data.error : `Razorpay request failed (${res.status})`);
  }
  return data;
}

interface BillingPlan {
  id: string;
  name: string;
  amount_minor?: number;
  currency?: string;
}

interface TestOrderRow {
  id: string;
  provider_id: string | null;
  amount: number;
  verified_at: string | null;
  created_at: string;
}

interface TestEventRow {
  id: string;
  kind: string;
  order_id: string | null;
  received_at: string;
}

function makeUuid(): string {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (ch) => {
    const r = Math.floor(Math.random() * 16);
    const v = ch === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export function RazorpayTestCheckoutCard() {
  const [plans, setPlans] = useState<BillingPlan[]>([]);
  const [selectedPlanId, setSelectedPlanId] = useState('');
  const [orders, setOrders] = useState<TestOrderRow[]>([]);
  const [events, setEvents] = useState<TestEventRow[]>([]);
  const [loading,setLoading]=useState(true);
  const [loadFailed,setLoadFailed]=useState(false);
  const [busy, setBusy] = useState(false);
  const [statusMessage, setStatusMessage] = useState('');
  const [qrVisible, setQrVisible] = useState(false);
  const [qrSession, setQrSession] = useState<QrPaymentSession | null>(null);
  const [qrError, setQrError] = useState('');
  const [qrFallbackAvailable, setQrFallbackAvailable] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    setLoadFailed(false);
    try {
      const [plansRes, historyRes] = await Promise.all([
        razorpayRequest('plans'),
        razorpayRequest('history'),
      ]);
      const list: BillingPlan[] = Array.isArray(plansRes.plans) ? plansRes.plans : [];
      setPlans(list);
      setSelectedPlanId(old=>list.some(plan=>plan.id===old)?old:list[0]?.id||'');
      setOrders(Array.isArray(historyRes.orders) ? historyRes.orders : []);
      setEvents(Array.isArray(historyRes.events) ? historyRes.events : []);
    } catch {
      setLoadFailed(true);
      setPlans([]);
      setSelectedPlanId('');
      setOrders([]);
      setEvents([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const initial=setTimeout(()=>void loadData(),0);
    return ()=>clearTimeout(initial);
  }, [loadData]);

  const startQrCheckout = useCallback(async () => {
    if (!selectedPlanId) {
      setStatusMessage('Select an enabled INR plan first.');
      return;
    }
    setQrVisible(true);
    setQrSession(null);
    setQrError('');
    setQrFallbackAvailable(false);
    setBusy(true);
    try {
      const res = (await razorpayRequest('qr', 'POST', {
        id: makeUuid(),
        plan: selectedPlanId,
        expiresInSeconds: 900,
      })) as QrPaymentSession;
      setQrSession(res);
      void loadData();
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Razorpay QR generation failed.';
      setQrError(message);
      setQrFallbackAvailable(true);
    } finally {
      setBusy(false);
    }
  }, [selectedPlanId, loadData]);

  const refreshQrStatus = useCallback(async () => {
    if (!qrSession?.id) return;
    setBusy(true);
    setQrError('');
    try {
      const res = (await razorpayRequest(`qr/${qrSession.id}`)) as QrPaymentSession;
      setQrSession(res);
      void loadData();
    } catch (err) {
      setQrError(err instanceof Error ? err.message : 'Could not fetch QR status.');
      setQrFallbackAvailable(true);
    } finally {
      setBusy(false);
    }
  }, [qrSession, loadData]);

  const regenerateQr = useCallback(async () => {
    if (!qrSession?.id) return;
    setBusy(true);
    setQrError('');
    try {
      const res = (await razorpayRequest(`qr/${qrSession.id}/regenerate`, 'POST', {
        expiresInSeconds: 900,
      })) as QrPaymentSession;
      setQrSession(res);
      void loadData();
    } catch (err) {
      setQrError(err instanceof Error ? err.message : 'Could not regenerate QR code.');
      setQrFallbackAvailable(true);
    } finally {
      setBusy(false);
    }
  }, [qrSession, loadData]);

  const startStandardFallback = useCallback(async () => {
    if (!selectedPlanId) {
      setStatusMessage('Select an enabled INR plan first.');
      return;
    }
    setBusy(true);
    setQrError('');
    try {
      const res = (await razorpayRequest('orders', 'POST', {
        id: makeUuid(),
        plan: selectedPlanId,
      })) as { provider_id?: string; amount?: number };
      setQrVisible(false);
      setStatusMessage(
        `Standard Razorpay Test order created: ${res.provider_id ?? 'pending'} (₹${((res.amount ?? 0) / 100).toFixed(2)}). No live entitlement granted.`,
      );
      void loadData();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Standard Razorpay order creation failed.';
      setStatusMessage(msg);
      setQrError(msg);
    } finally {
      setBusy(false);
    }
  }, [selectedPlanId, loadData]);

  return (
    <View style={styles.card}>
      <View style={styles.header}>
        <Text style={styles.title}>Razorpay Test Checkout</Text>
        <Pressable accessibilityLabel="Retry sandbox" disabled={loading} onPress={() => void loadData()} hitSlop={10} accessibilityRole="button">
          <RefreshCw size={16} color={COLORS.blue} />
        </Pressable>
      </View>

      <View style={styles.banner}>
        <ShieldAlert size={14} color={COLORS.amberText} />
        <Text style={styles.bannerTxt}>
          Test payments only. Live payments are disabled.
        </Text>
      </View>

      {loading ? <ActivityIndicator color={COLORS.blue} /> : null}

      {loadFailed&&<Text accessibilityRole="alert" style={styles.muted}>Sandbox unavailable. Check access and retry.</Text>}
      {!loading&&!loadFailed&&<>
      {plans.length > 0 ? (
        <View style={styles.planList}>
          {plans.map((p) => {
            const selected = p.id === selectedPlanId;
            return (
              <Pressable
                key={p.id}
                style={[styles.planChip, selected && styles.planChipSelected]}
                onPress={() => setSelectedPlanId(p.id)}
                accessibilityRole="button"
              >
                <Text style={[styles.planTxt, selected && { color: COLORS.white }]}>
                  {p.name}
                  {typeof p.amount_minor === 'number' ? ` · ₹${(p.amount_minor / 100).toFixed(0)}` : ''}
                </Text>
              </Pressable>
            );
          })}
        </View>
      ) : (
        <Text style={styles.muted}>No test plans are enabled.</Text>
      )}

      {!!selectedPlanId&&<View style={styles.actions}>
        <Pressable
          style={[styles.btn, styles.primaryBtn]}
          disabled={busy || !selectedPlanId}
          onPress={() => void startQrCheckout()}
          accessibilityRole="button"
        >
          <QrCode size={15} color={COLORS.white} />
          <Text style={styles.primaryTxt}>Pay with UPI QR (Test)</Text>
        </Pressable>
        <Pressable
          style={[styles.btn, styles.secondaryBtn]}
          disabled={busy || !selectedPlanId}
          onPress={() => void startStandardFallback()}
          accessibilityRole="button"
        >
          <CreditCard size={15} color={COLORS.blue} />
          <Text style={styles.secondaryTxt}>Standard Order</Text>
        </Pressable>
      </View>}

      {statusMessage ? <Text style={styles.status}>{statusMessage}</Text> : null}

      <View style={styles.historyBlock}>
        <Text style={styles.subTitle}>
          Test History ({orders.length} orders · {events.length} webhook events)
        </Text>
        {events.slice(0, 3).map((evt) => (
          <Text key={evt.id} style={styles.histRow}>
            {evt.kind} · {evt.order_id ?? 'no-ref'}
          </Text>
        ))}
      </View>

      </>}
      <QrPaymentModal
        visible={qrVisible}
        session={qrSession}
        busy={busy}
        error={qrError}
        fallbackAvailable={qrFallbackAvailable}
        onClose={() => setQrVisible(false)}
        onRefreshStatus={() => void refreshQrStatus()}
        onRegenerate={() => void regenerateQr()}
        onFallbackCheckout={() => void startStandardFallback()}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: COLORS.white,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: COLORS.slateBorder,
    padding: 14,
    gap: 10,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  title: {
    fontSize: 15,
    fontWeight: '700',
    color: COLORS.navy,
  },
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: COLORS.amberBg,
    borderRadius: 8,
    padding: 8,
  },
  bannerTxt: {
    fontSize: 11,
    fontWeight: '600',
    color: COLORS.amberText,
    flex: 1,
  },
  planList: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  planChip: {
    borderRadius: 999,
    borderWidth: 1,
    borderColor: COLORS.slateBorder,
    backgroundColor: COLORS.canvas,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  planChipSelected: {
    backgroundColor: COLORS.blue,
    borderColor: COLORS.blue,
  },
  planTxt: {
    fontSize: 12,
    fontWeight: '600',
    color: COLORS.navy,
  },
  actions: {
    flexDirection: 'row',
    gap: 8,
  },
  btn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 10,
    borderRadius: 10,
  },
  primaryBtn: {
    backgroundColor: COLORS.blue,
  },
  primaryTxt: {
    color: COLORS.white,
    fontSize: 12,
    fontWeight: '700',
  },
  secondaryBtn: {
    backgroundColor: COLORS.blueSoft,
    borderWidth: 1,
    borderColor: COLORS.blueBorder,
  },
  secondaryTxt: {
    color: COLORS.blue,
    fontSize: 12,
    fontWeight: '600',
  },
  status: {
    fontSize: 12,
    color: COLORS.slateDark,
  },
  muted: {
    fontSize: 12,
    color: COLORS.slateText,
  },
  historyBlock: {
    borderTopWidth: 1,
    borderTopColor: COLORS.slateBorder,
    paddingTop: 8,
    gap: 4,
  },
  subTitle: {
    fontSize: 12,
    fontWeight: '700',
    color: COLORS.navy,
  },
  histRow: {
    fontSize: 11,
    color: COLORS.slateText,
  },
});
