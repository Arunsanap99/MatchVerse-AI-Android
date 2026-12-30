import { Text, TextInput } from '@/components/mv/Typography';
import { getSupabaseClient } from '@/lib/supabase';
import { router, useLocalSearchParams } from 'expo-router';
import { Check, Circle, Eye, EyeOff, KeyRound, Lock, Mail } from 'lucide-react-native';
import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { BackHeader } from '@/components/mv/AppHeader';
import { BrandLogo } from '@/components/mv/BrandLogo';
import { COLORS } from '@/constants/mockData';
import { useAuth } from '@/providers/AuthProvider';

export default function ForgotPasswordScreen() {
  const { sendPasswordReset, verifyRecoveryOtp, updatePassword } = useAuth();
  const [email, setEmail] = useState('');
  const [otp, setOtp] = useState<string[]>(Array(6).fill(''));
  const [sentAt, setSentAt] = useState(0);
  const [now, setNow] = useState(Date.now);
  const seconds = Math.max(0, 60 - Math.floor((now - sentAt) / 1000));
  const expired = !!sentAt && now >= sentAt + 600000;
  const [newPwd, setNewPwd] = useState('');
  const [confirmPwd, setConfirmPwd] = useState('');
  const [showPwd, setShowPwd] = useState(false);
  const [sendingCode, setSendingCode] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [codeVerified, setCodeVerified] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);
  const { code, token_hash, access_token, refresh_token } = useLocalSearchParams<{
    code?: string;
    token_hash?: string;
    access_token?: string;
    refresh_token?: string;
  }>();
  const recovery = useRef<{ key: string; task: Promise<string> } | null>(null);
  useEffect(() => {
    const key =
      typeof code === 'string' && code
        ? `code:${code}`
        : typeof token_hash === 'string' && token_hash
          ? `hash:${token_hash}`
          : typeof access_token === 'string' && access_token && typeof refresh_token === 'string' && refresh_token
            ? `tokens:${access_token.slice(0, 16)}`
            : '';
    if (!key) return;
    let live = true;
    if (recovery.current?.key !== key) {
      const task = Promise.resolve().then(async () => {
        if (typeof code === 'string' && code) {
          const { data, error } = await getSupabaseClient().auth.exchangeCodeForSession(code);
          if (error || !('redirectType' in data) || data.redirectType !== 'recovery' || !data.user?.email)
            throw Error();
          return data.user.email;
        }
        if (typeof token_hash === 'string' && token_hash) {
          const { data, error } = await getSupabaseClient().auth.verifyOtp({
            token_hash,
            type: 'recovery',
          });
          if (error || !data.session || !data.user?.email) throw Error();
          return data.user.email;
        }
        const { data, error } = await getSupabaseClient().auth.setSession({
          access_token: String(access_token),
          refresh_token: String(refresh_token),
        });
        if (error || !data.session || !data.user?.email) throw Error();
        return data.user.email;
      });
      recovery.current = { key, task };
    }
    recovery.current.task
      .then((address) => {
        if (!live) return;
        setEmail(address);
        setCodeVerified(true);
        setInfoMsg('Recovery link verified. Choose a new password.');
      })
      .catch(() => {
        if (live) setErrorMsg('Recovery link expired or opened on another device. Request a new link.');
      });
    return () => {
      live = false;
    };
  }, [code, token_hash, access_token, refresh_token]);
  const refs = useRef<({ focus?: () => void } | null)[]>([]);

  useEffect(() => {
    if (!sentAt || expired || codeVerified) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [sentAt, expired, codeVerified]);

  const hasLen = newPwd.length >= 8;
  const hasNum = /\d/.test(newPwd);
  const hasSym = /[^A-Za-z0-9]/.test(newPwd);
  const otpCode = otp.join('');

  const handleSendCode = async () => {
    setErrorMsg(null);
    setInfoMsg(null);
    const trimmedEmail = email.trim();
    if (!trimmedEmail || !trimmedEmail.includes('@')) {
      setErrorMsg('Enter a valid email address first.');
      return;
    }
    setSendingCode(true);
    try {
      const res = await sendPasswordReset(trimmedEmail);
      if (res.error) {
        setErrorMsg(res.error);
        return;
      }
      setOtp(Array(6).fill(''));
      setSentAt(Date.now());
      setNow(Date.now());
      setInfoMsg(
        'If an email-based account exists for this address, a recovery email was requested. Check Inbox and Spam/Junk (codes expire in 10 minutes). Google-only accounts should sign in with Google.',
      );
    } catch {
      setErrorMsg('Unable to request recovery. Check your connection.');
    } finally {
      setSendingCode(false);
    }
  };

  const handleResetPassword = async () => {
    setErrorMsg(null);
    setInfoMsg(null);

    if (!email.trim() || !email.trim().includes('@')) {
      setErrorMsg('Enter your account email address.');
      return;
    }
    if (!codeVerified && expired) {
      setErrorMsg('Code expired. Request another email.');
      return;
    }
    if (!codeVerified && otpCode.length !== 6) {
      setErrorMsg('Enter the 6-digit recovery code sent to your email.');
      return;
    }
    if (!hasLen || !hasNum || !hasSym) {
      setErrorMsg('Password must be 8+ characters with at least 1 number and 1 symbol.');
      return;
    }
    if (newPwd !== confirmPwd) {
      setErrorMsg('Passwords do not match.');
      return;
    }

    setResetting(true);
    try {
      if (!codeVerified) {
        const verifyRes = await verifyRecoveryOtp(email.trim(), otpCode);
        if (verifyRes.error) {
          setErrorMsg(verifyRes.error);
          return;
        }
        setCodeVerified(true);
      }

      const updateRes = await updatePassword(newPwd);
      if (updateRes.error) {
        setErrorMsg(updateRes.error);
        return;
      }

      router.replace('/home');
    } catch {
      setErrorMsg('Password change could not be confirmed. Check your connection.');
    } finally {
      setResetting(false);
    }
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View>
        <BackHeader title="" />
        <View pointerEvents="none" style={{ position: 'absolute', alignSelf: 'center', top: 19 }}>
          <BrandLogo size={31} withWordmark />
        </View>
      </View>
      <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
        <View style={styles.topCenter}>
          <View style={styles.keyBadge}>
            <KeyRound size={24} color={COLORS.blue} />
          </View>
          <Text style={styles.heading}>Reset Password</Text>
          <Text style={styles.sub}>
            {codeVerified ? 'Set your new password.' : 'Use your recovery link or enter the 6-digit code.'}
          </Text>
        </View>

        {!!errorMsg && (
          <View style={styles.errorBanner}>
            <Text style={styles.errorText}>{errorMsg}</Text>
          </View>
        )}

        {!!infoMsg && (
          <View style={styles.infoBanner}>
            <Text style={styles.infoText}>{infoMsg}</Text>
          </View>
        )}

        {!codeVerified && (
          <>
            <View style={styles.card}>
              <Text style={styles.label}>Email Address</Text>
              <View style={styles.inputRow}>
                <Mail size={16} color={COLORS.slateText} />
                <TextInput
                  style={styles.input}
                  value={email}
                  editable={!sendingCode && !resetting}
                  onChangeText={(v) => {
                    setEmail(v);
                    setOtp(Array(6).fill(''));
                    setSentAt(0);
                    setInfoMsg(null);
                    setErrorMsg(null);
                  }}
                  keyboardType="email-address"
                  autoCapitalize="none"
                  placeholder="Enter your email address"
                  placeholderTextColor="#94A3B8"
                />
              </View>
              <Pressable
                style={[styles.sendBtn, (sendingCode || resetting || seconds > 0) && styles.btnDisabled]}
                onPress={handleSendCode}
                disabled={sendingCode || resetting || seconds > 0}
              >
                {sendingCode ? (
                  <ActivityIndicator color={COLORS.white} size="small" />
                ) : (
                  <Text style={styles.btnText}>
                    {seconds > 0
                      ? `Resend in 00:${String(seconds).padStart(2, '0')}`
                      : sentAt > 0
                        ? 'Resend Reset Code'
                        : 'Send Reset Code'}
                  </Text>
                )}
              </Pressable>
            </View>
            <View style={styles.card}>
              <Text style={styles.label}>Verification Code</Text>
              <View style={styles.otpRow}>
                {otp.map((digit, i) => (
                  <TextInput
                    key={i}
                    ref={(el) => {
                      refs.current[i] = el;
                    }}
                    style={[styles.otpBox, digit.length > 0 && styles.otpBoxActive]}
                    accessibilityLabel={'Code digit ' + (i + 1)}
                    maxLength={6}
                    autoComplete={i === 0 ? 'one-time-code' : 'off'}
                    textContentType={i === 0 ? 'oneTimeCode' : 'none'}
                    importantForAutofill={i === 0 ? 'yes' : 'no'}
                    editable={!sendingCode && !resetting}
                    selectTextOnFocus
                    onKeyPress={({ nativeEvent }) => {
                      if (nativeEvent.key === 'Backspace' && !digit && i > 0) refs.current[i - 1]?.focus?.();
                    }}
                    keyboardType="number-pad"
                    value={digit}
                    onChangeText={(txt) => {
                      if (/^[0-9]{6}$/.test(txt)) {
                        setOtp(txt.split(''));
                        refs.current[5]?.focus?.();
                        return;
                      }
                      const next = [...otp];
                      next[i] = txt.replace(/[^0-9]/g, '').slice(-1);
                      setOtp(next);
                      if (next[i] && i < 5) refs.current[i + 1]?.focus?.();
                    }}
                  />
                ))}
              </View>
              <Text style={styles.resendText}>
                {expired
                  ? 'Code expired. Request another email.'
                  : otpCode.length === 6
                    ? '6-digit code entered.'
                    : 'Enter the 6-digit code from your recovery email'}
              </Text>
            </View>
          </>
        )}
        <View style={styles.card}>
          <Text style={styles.label}>New Password</Text>
          <View style={styles.inputRow}>
            <Lock size={16} color={COLORS.slateText} />
            <TextInput
              style={styles.input}
              value={newPwd}
              onChangeText={setNewPwd}
              secureTextEntry={!showPwd}
              autoCapitalize="none"
              placeholder="New password"
              placeholderTextColor="#94A3B8"
            />
            <Pressable onPress={() => setShowPwd((v) => !v)}>
              {showPwd ? (
                <EyeOff size={16} color={COLORS.slateText} />
              ) : (
                <Eye size={16} color={COLORS.slateText} />
              )}
            </Pressable>
          </View>

          <Text style={[styles.label, { marginTop: 12 }]}>Confirm Password</Text>
          <View style={styles.inputRow}>
            <Lock size={16} color={COLORS.slateText} />
            <TextInput
              style={styles.input}
              value={confirmPwd}
              onChangeText={setConfirmPwd}
              secureTextEntry={!showPwd}
              autoCapitalize="none"
              placeholder="Re-enter your password"
              placeholderTextColor="#94A3B8"
            />
          </View>

          <View style={styles.rulesRow}>
            {[
              { ok: hasLen, label: '8+ chars' },
              { ok: hasNum, label: '1 number' },
              { ok: hasSym, label: '1 symbol' },
            ].map((r) => (
              <View key={r.label} style={[styles.rulePill, r.ok && styles.rulePillOk]}>
                {r.ok ? (
                  <Check size={11} color={COLORS.greenText} strokeWidth={3} />
                ) : (
                  <Circle size={9} color={COLORS.slateText} strokeWidth={2.5} />
                )}
                <Text style={[styles.ruleText, r.ok && styles.ruleTextOk]}>{r.label}</Text>
              </View>
            ))}
          </View>
        </View>

        {(() => {
          const canSubmit =
            !resetting &&
            !sendingCode &&
            (codeVerified || (otpCode.length === 6 && !expired)) &&
            hasLen &&
            hasNum &&
            hasSym &&
            newPwd.length > 0 &&
            newPwd === confirmPwd;
          return (
            <Pressable
              style={[styles.submitBtn, !canSubmit && styles.btnDisabled]}
              onPress={handleResetPassword}
              disabled={!canSubmit}
            >
              {resetting ? (
                <ActivityIndicator color={COLORS.white} size="small" />
              ) : (
                <Text style={styles.btnText}>Reset Password</Text>
              )}
            </Pressable>
          );
        })()}

        <View style={styles.bottomLink}>
          <Text style={styles.remember}>Remember your password? </Text>
          <Pressable onPress={() => router.replace('/auth')}>
            <Text style={styles.link}>Sign In</Text>
          </Pressable>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: COLORS.white },
  scroll: { padding: 18, paddingBottom: 32, gap: 12 },
  topCenter: { alignItems: 'center', marginBottom: 4 },
  keyBadge: {
    width: 52,
    height: 52,
    borderRadius: 26,
    backgroundColor: COLORS.blueSoft,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 14,
    marginBottom: 10,
  },
  heading: { fontSize: 28, fontWeight: '700', color: COLORS.navy },
  sub: { fontSize: 14, color: COLORS.slateText, textAlign: 'center', marginTop: 4 },
  errorBanner: {
    backgroundColor: '#FEE2E2',
    borderColor: '#EF4444',
    borderWidth: 1,
    borderRadius: 7,
    padding: 10,
  },
  errorText: { fontSize: 12, color: '#991B1B', lineHeight: 17 },
  infoBanner: {
    backgroundColor: COLORS.greenBg,
    borderColor: COLORS.greenText,
    borderWidth: 1,
    borderRadius: 7,
    padding: 10,
  },
  infoText: { fontSize: 12, color: COLORS.greenText, lineHeight: 17 },
  card: {
    backgroundColor: COLORS.white,
    padding: 0,
  },
  label: { fontSize: 14, fontWeight: '600', color: COLORS.navy, marginBottom: 6 },
  inputRow: {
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
  input: { flex: 1, minWidth: 0, fontSize: 15, color: COLORS.navy },
  sendBtn: {
    backgroundColor: COLORS.blue,
    borderRadius: 8,
    paddingVertical: 11,
    alignItems: 'center',
    marginTop: 10,
    minHeight: 42,
    justifyContent: 'center',
  },
  btnDisabled: { opacity: 0.6 },
  otpRow: { flexDirection: 'row', justifyContent: 'space-between', gap: 4 },
  otpBox: {
    flex: 1,
    minWidth: 0,
    width: 0,
    paddingHorizontal: 0,
    height: 44,
    borderRadius: 7,
    borderWidth: 1,
    borderColor: COLORS.slateBorder,
    textAlign: 'center',
    fontSize: 18,
    fontWeight: '800',
    color: COLORS.navy,
    backgroundColor: COLORS.white,
  },
  otpBoxActive: { borderColor: COLORS.blue, borderWidth: 1.5, backgroundColor: COLORS.white },
  resendText: { fontSize: 11.5, color: COLORS.slateText, marginTop: 8, textAlign: 'center' },
  rulesRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 12 },
  rulePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: COLORS.slate,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 999,
  },
  rulePillOk: { backgroundColor: COLORS.greenBg },
  ruleText: { fontSize: 11, fontWeight: '600', color: COLORS.slateDark },
  ruleTextOk: { color: COLORS.greenText },
  submitBtn: {
    backgroundColor: COLORS.blue,
    borderRadius: 8,
    paddingVertical: 14,
    alignItems: 'center',
    marginTop: 4,
    minHeight: 48,
    justifyContent: 'center',
  },
  btnText: { color: COLORS.white, fontSize: 14, fontWeight: '700' },
  bottomLink: { flexDirection: 'row', justifyContent: 'center', marginTop: 6 },
  remember: { fontSize: 14, color: COLORS.slateText },
  link: { fontSize: 14, fontWeight: '700', color: COLORS.blue },
});
