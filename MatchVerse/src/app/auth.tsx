import { authMessage, digits, validCode } from '@/lib/authMessages';
import * as WebBrowser from 'expo-web-browser';
import { getSupabaseClient } from '@/lib/supabase';
import { Text, TextInput } from '@/components/mv/Typography';
import { router, useLocalSearchParams } from 'expo-router';
import { Check, Eye, EyeOff, Lock, Mail, Phone, User } from 'lucide-react-native';
import React, { useState } from 'react';
import { Image, ActivityIndicator, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { BackHeader } from '@/components/mv/AppHeader';
import { BrandLogo } from '@/components/mv/BrandLogo';
import { COLORS } from '@/constants/mockData';
import { useAuth } from '@/providers/AuthProvider';

import { googleReturn, oncePerCallback } from '@/lib/oauthReturn';
const finishOAuth = oncePerCallback(async (code) => {
  const { data, error } = await getSupabaseClient().auth.exchangeCodeForSession(code);
  return !error && !!data.session;
});
export default function AuthScreen() {
  const params = useLocalSearchParams<{
    mode?: string;
    code?: string;
    error?: string;
    error_code?: string;
  }>();
  const { signIn, signUp, isConfigured } = useAuth();
  const [mode, setMode] = useState<'signin' | 'register'>(params.mode === 'register' ? 'register' : 'signin');
  const [showPwd, setShowPwd] = useState(false);
  const [agreed, setAgreed] = useState(true);
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [formBusy, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);

  const isSignIn = mode === 'signin';

  const [pendingEmail, setPendingEmail] = useState('');
  const [otp, setOtp] = useState('');
  const [sentAt, setSentAt] = useState(0);
  const [now, setNow] = useState(Date.now);
  const seconds = Math.max(0, 60 - Math.floor((now - sentAt) / 1000));
  const expired = !!sentAt && now >= sentAt + 600000;
  React.useEffect(() => {
    if (!pendingEmail || expired || !sentAt) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [pendingEmail, expired, sentAt]);
  function issued(isResend = false) {
    const t = Date.now();
    setSentAt(t);
    setNow(t);
    setOtp('');
    setInfoMsg(
      isResend
        ? 'A new verification email was requested. Check Inbox and Spam/Junk for the latest 6-digit code or link (expires in 10 minutes). If nothing arrives, email delivery may be rate-limited or blocked.'
        : 'Verification email requested. Check Inbox and Spam/Junk for a 6-digit code or verification link (expires in 10 minutes). If nothing arrives, tap Resend or continue with Google.',
    );
  }
  async function resend() {
    if (submitting || seconds || !pendingEmail) return;
    setSubmitting(true);
    setErrorMsg(null);
    setInfoMsg(null);
    try {
      const { error } = await getSupabaseClient().auth.resend({
        type: 'signup',
        email: pendingEmail,
        options: { emailRedirectTo: 'matchverse://auth' },
      });
      if (error) throw error;
      issued(true);
    } catch (e) {
      setErrorMsg(authMessage(e));
    } finally {
      setSubmitting(false);
    }
  }
  const [processed, setProcessed] = useState('');
  const denied = params.error || params.error_code;
  const code = denied ? undefined : params.code;
  const visibleError = errorMsg || (denied ? 'Sign-in was not completed. Please try again.' : null);
  const submitting = formBusy || (isConfigured && typeof code === 'string' && !!code && processed !== code);
  React.useEffect(() => {
    if (typeof code !== 'string' || !code || !isConfigured || processed === code) return;
    let active = true;
    finishOAuth(code)
      .then((ok) => {
        if (active) {
          if (ok) router.replace('/home');
          else setErrorMsg('Sign-in link expired. Please try again.');
        }
      })
      .finally(() => {
        if (active) setProcessed(code);
      });
    return () => {
      active = false;
    };
  }, [code, isConfigured, processed]);
  const google = async () => {
    if (!isSignIn && !agreed) {
      setErrorMsg('Accept the terms to create an account.');
      return;
    }
    setSubmitting(true);
    setErrorMsg(null);
    try {
      const redirectTo = 'matchverse://auth';
      const { data, error } = await getSupabaseClient().auth.signInWithOAuth({
        provider: 'google',
        options: { redirectTo, skipBrowserRedirect: true },
      });
      if (error || !data.url) throw Error();
      const result = await WebBrowser.openAuthSessionAsync(data.url, redirectTo);
      if (result.type !== 'success') {
        setInfoMsg('Google sign-in was cancelled.');
        return;
      }
      const returned = googleReturn(result.url);
      if (!(await finishOAuth(returned))) throw Error();
      router.replace('/home');
    } catch {
      setErrorMsg('Google sign-in could not finish. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };
  const verify = async () => {
    if (submitting || !validCode(otp) || expired) return;
    setSubmitting(true);
    setErrorMsg(null);
    try {
      const { data, error } = await getSupabaseClient().auth.verifyOtp({
        type: 'signup',
        email: pendingEmail,
        token: otp,
      });
      if (error || !data.session) throw error;
      router.replace('/upload-resume');
    } catch (error) {
      setErrorMsg(authMessage(error));
    } finally {
      setSubmitting(false);
    }
  };
  const switchMode = (next: 'signin' | 'register') => {
    setPendingEmail('');
    setSentAt(0);
    setOtp('');
    setMode(next);
    setErrorMsg(null);
    setInfoMsg(null);
  };

  const handleSubmit = async () => {
    setErrorMsg(null);
    setInfoMsg(null);

    const trimmedEmail = email.trim();
    if (!trimmedEmail || !trimmedEmail.includes('@')) {
      setErrorMsg('Enter a valid email address.');
      return;
    }
    if (!password || (!isSignIn && password.length < 8)) {
      setErrorMsg(isSignIn ? 'Enter your password.' : 'Password must be at least 8 characters long.');
      return;
    }
    if (!isSignIn) {
      if (!fullName.trim()) {
        setErrorMsg('Enter your full name.');
        return;
      }
      if (!agreed) {
        setErrorMsg('Please agree to the Terms & Privacy Policy.');
        return;
      }
    }

    setSubmitting(true);
    try {
      if (isSignIn) {
        const res = await signIn(trimmedEmail, password);
        if (res.needsEmailConfirmation) {
          setPendingEmail(trimmedEmail.toLowerCase());
          setPassword('');
          setSentAt(0);
          setInfoMsg('Enter the latest 6-digit code from your email, or tap "Resend verification email" below to request a new one.');
        }
        if (res.error) {
          setErrorMsg(res.error);
          return;
        }
        router.replace('/home');
      } else {
        const res = await signUp({
          email: trimmedEmail,
          password,
          fullName: fullName.trim(),
          phone: phone.trim(),
        });
        if (res.error) {
          setErrorMsg(res.error);
          return;
        }
        if (res.needsEmailConfirmation) {
          issued();
          setPassword('');
          setPendingEmail(trimmedEmail.toLowerCase());
          setMode('signin');
          return;
        }
        router.replace('/upload-resume');
      }
    } catch {
      setErrorMsg('Authentication could not be confirmed. Check your connection.');
    } finally {
      setSubmitting(false);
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
        <View style={styles.toggle}>
          <Pressable
            style={[styles.toggleBtn, isSignIn && styles.toggleActive]}
            disabled={submitting}
            onPress={() => switchMode('signin')}
          >
            <Text style={[styles.toggleText, isSignIn && styles.toggleTextActive]}>Sign In</Text>
          </Pressable>
          <Pressable
            style={[styles.toggleBtn, !isSignIn && styles.toggleActive]}
            disabled={submitting}
            onPress={() => switchMode('register')}
          >
            <Text style={[styles.toggleText, !isSignIn && styles.toggleTextActive]}>Create Account</Text>
          </Pressable>
        </View>

        <View style={styles.card}>
          <Text style={styles.heading}>
            {pendingEmail ? 'Verify your email' : isSignIn ? 'Welcome Back' : 'Create Account'}
          </Text>
          <Text style={[styles.sub, !isSignIn && { marginBottom: 18 }]}>
            {pendingEmail
              ? pendingEmail
              : isSignIn
                ? 'Sign in to access your AI job matches and career dashboard'
                : 'Start matching with top AI-curated roles'}
          </Text>

          {!isConfigured && (
            <View style={styles.warnBanner}>
              <Text style={styles.warnText}>
                Supabase URL is not configured yet. Add EXPO_PUBLIC_SUPABASE_URL to .env to enable
                authentication.
              </Text>
            </View>
          )}

          {!!visibleError && (
            <View style={styles.errorBanner}>
              <Text style={styles.errorText}>{visibleError}</Text>
            </View>
          )}

          {!!infoMsg && (
            <View style={styles.infoBanner}>
              <Text style={styles.infoText}>{infoMsg}</Text>
            </View>
          )}

          {!!pendingEmail && (
            <View style={styles.field}>
              <TextInput
                accessibilityLabel="Signup verification code"
                style={styles.inputRow}
                placeholder="Enter 6-digit verification code"
                textContentType="oneTimeCode"
                autoComplete="one-time-code"
                importantForAutofill="yes"
                editable={!submitting}
                keyboardType="number-pad"
                maxLength={6}
                value={otp}
                onChangeText={(t) => setOtp(digits(t))}
              />
              <Pressable
                disabled={submitting || !validCode(otp) || expired}
                onPress={verify}
                style={[styles.primaryBtn, (submitting || !validCode(otp) || expired) && styles.btnDisabled]}
              >
                {submitting ? (
                  <ActivityIndicator color={COLORS.white} />
                ) : (
                  <Text style={styles.primaryBtnText}>Verify email</Text>
                )}
              </Pressable>
              {expired && <Text style={styles.errorText}>Code expired. Request another email.</Text>}
              <Pressable
                disabled={submitting || seconds > 0}
                onPress={resend}
                style={{ paddingVertical: 14 }}
              >
                <Text style={styles.link}>
                  {seconds ? 'Resend in ' + seconds + 's' : 'Resend verification email'}
                </Text>
              </Pressable>
              <Pressable disabled={submitting} onPress={() => switchMode('signin')}>
                <Text style={styles.link}>Back to sign in</Text>
              </Pressable>
            </View>
          )}
          {!pendingEmail && (
            <>
              {!isSignIn && (
                <View style={[styles.field, !isSignIn && { marginBottom: 11 }]}>
                  <Text style={styles.label}>Full Name</Text>
                  <View style={[styles.inputRow, !isSignIn && { height: 42 }]}>
                    <User size={16} color={COLORS.slateText} />
                    <TextInput
                      style={styles.input}
                      value={fullName}
                      onChangeText={setFullName}
                      placeholder="Enter your full name"
                      placeholderTextColor="#94A3B8"
                      autoComplete="name"
                    />
                  </View>
                </View>
              )}

              <View style={styles.field}>
                <Text style={styles.label}>Email Address</Text>
                <View style={styles.inputRow}>
                  <Mail size={16} color={COLORS.slateText} />
                  <TextInput
                    style={styles.input}
                    value={email}
                    onChangeText={setEmail}
                    keyboardType="email-address"
                    autoCapitalize="none"
                    autoComplete="email"
                    placeholder="Enter your email address"
                    placeholderTextColor="#94A3B8"
                  />
                </View>
              </View>

              {!isSignIn && (
                <View style={styles.field}>
                  <Text style={styles.label}>Phone Number (Optional)</Text>
                  <View style={styles.inputRow}>
                    <Phone size={16} color={COLORS.slateText} />
                    <TextInput
                      style={styles.input}
                      value={phone}
                      onChangeText={setPhone}
                      keyboardType="phone-pad"
                      placeholder="e.g. +91 98765 43210"
                      placeholderTextColor="#94A3B8"
                    />
                  </View>
                </View>
              )}

              <View style={styles.field}>
                <Text style={styles.label}>Password</Text>
                <View style={styles.inputRow}>
                  <Lock size={16} color={COLORS.slateText} />
                  <TextInput
                    style={styles.input}
                    value={password}
                    onChangeText={setPassword}
                    secureTextEntry={!showPwd}
                    autoCapitalize="none"
                    placeholder={isSignIn ? 'Enter your password' : 'Minimum 8 characters'}
                    placeholderTextColor="#94A3B8"
                  />
                  <Pressable onPress={() => setShowPwd((v) => !v)} hitSlop={8}>
                    {showPwd ? (
                      <EyeOff size={16} color={COLORS.slateText} />
                    ) : (
                      <Eye size={16} color={COLORS.slateText} />
                    )}
                  </Pressable>
                </View>
              </View>

              {isSignIn ? (
                <Pressable style={styles.forgotWrap} onPress={() => router.push('/forgot-password')}>
                  <Text style={styles.link}>Forgot Password?</Text>
                </Pressable>
              ) : (
                <Pressable style={styles.checkRow} onPress={() => setAgreed((v) => !v)}>
                  <View style={[styles.checkbox, agreed && styles.checkboxOn]}>
                    {agreed && <Check size={12} color={COLORS.white} strokeWidth={3} />}
                  </View>
                  <Text style={styles.checkText}>
                    I agree to the{' '}
                    <Text style={styles.link} onPress={() => router.push('/legal')}>
                      Terms & Privacy Policy
                    </Text>
                  </Text>
                </Pressable>
              )}

              <Pressable
                style={[styles.primaryBtn, submitting && styles.btnDisabled]}
                onPress={handleSubmit}
                disabled={submitting}
              >
                {submitting ? (
                  <ActivityIndicator color={COLORS.white} size="small" />
                ) : (
                  <Text style={styles.primaryBtnText}>{isSignIn ? 'Sign In' : 'Create Account'}</Text>
                )}
              </Pressable>

              <View style={[styles.dividerRow, !isSignIn && { marginVertical: 13 }]}>
                <View style={styles.divider} />
                <Text style={styles.dividerText}>{isSignIn ? 'or continue with' : 'or sign up with'}</Text>
                <View style={styles.divider} />
              </View>

              <View style={isSignIn ? styles.oauthCol : styles.oauthRow}>
                <Pressable
                  style={[styles.oauthBtn, !isSignIn && { flex: 1 }]}
                  accessibilityRole="button"
                  onPress={google}
                  disabled={submitting || !isConfigured}
                >
                  <Image source={require('../../assets/google.png')} style={{ width: 20, height: 20 }} />
                  <Text style={styles.oauthText}>{isSignIn ? 'Continue with Google' : 'Google'}</Text>
                </Pressable>
                <Pressable style={[styles.oauthBtn, styles.oauthDisabled, !isSignIn && { flex: 1 }]} disabled>
                  <Text style={styles.linkedinIn}>in</Text>
                  <Text style={[styles.oauthText, styles.mutedText]}>
                    {isSignIn ? 'Continue with LinkedIn' : 'LinkedIn'}
                  </Text>
                </Pressable>
              </View>

              <Text style={{ fontSize: 11, color: COLORS.slateText, textAlign: 'center', marginTop: 7 }}>
                LinkedIn sign-in is unavailable
              </Text>
              <View style={styles.switchRow}>
                <Text style={styles.switchText}>
                  {isSignIn ? "Don't have an account? " : 'Already have an account? '}
                </Text>
                <Pressable disabled={submitting} onPress={() => switchMode(isSignIn ? 'register' : 'signin')}>
                  <Text style={styles.link}>{isSignIn ? 'Sign Up' : 'Sign In'}</Text>
                </Pressable>
              </View>
            </>
          )}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: COLORS.white },
  scroll: { paddingHorizontal: 24, paddingTop: 15, paddingBottom: 36 },
  logoWrap: { alignItems: 'center', marginBottom: 18 },
  toggle: {
    flexDirection: 'row',
    backgroundColor: COLORS.slate,
    padding: 4,
    borderRadius: 999,
    marginBottom: 28,
  },
  toggleBtn: {
    flex: 1,
    paddingVertical: 10,
    borderRadius: 999,
    alignItems: 'center',
  },
  toggleActive: { backgroundColor: COLORS.navy },
  toggleText: { fontSize: 14, fontWeight: '500', color: COLORS.slateDark },
  toggleTextActive: { color: COLORS.white },
  card: { backgroundColor: COLORS.white },
  heading: {
    fontSize: 30,
    letterSpacing: -0.9,
    fontWeight: '700',
    color: COLORS.navy,
    textAlign: 'center',
  },
  sub: {
    fontSize: 15.5,
    lineHeight: 22,
    color: COLORS.slateDark,
    textAlign: 'center',
    marginTop: 9,
    marginBottom: 24,
  },
  warnBanner: {
    backgroundColor: '#FEF3C7',
    borderColor: '#F59E0B',
    borderWidth: 1,
    borderRadius: 10,
    padding: 10,
    marginBottom: 12,
  },
  warnText: { fontSize: 12, color: '#92400E', lineHeight: 17 },
  errorBanner: {
    backgroundColor: '#FEE2E2',
    borderColor: '#EF4444',
    borderWidth: 1,
    borderRadius: 10,
    padding: 10,
    marginBottom: 12,
  },
  errorText: { fontSize: 12, color: '#991B1B', lineHeight: 17 },
  infoBanner: {
    backgroundColor: COLORS.greenBg,
    borderColor: COLORS.greenText,
    borderWidth: 1,
    borderRadius: 10,
    padding: 10,
    marginBottom: 12,
  },
  infoText: { fontSize: 12, color: COLORS.greenText, lineHeight: 17 },
  field: { marginBottom: 15 },
  label: { fontSize: 14, fontWeight: '600', color: COLORS.navy, marginBottom: 8 },
  inputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: COLORS.white,
    borderWidth: 1,
    borderColor: '#D1D5DB',
    borderRadius: 8,
    paddingHorizontal: 12,
    height: 46,
  },
  input: { flex: 1, fontSize: 15, color: COLORS.navy },
  forgotWrap: { alignSelf: 'flex-end', marginBottom: 24 },
  checkRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 14 },
  checkbox: {
    width: 18,
    height: 18,
    borderRadius: 5,
    borderWidth: 1.5,
    borderColor: '#94A3B8',
    alignItems: 'center',
    justifyContent: 'center',
  },
  checkboxOn: { backgroundColor: COLORS.blue, borderColor: COLORS.blue },
  checkText: { fontSize: 12, color: COLORS.slateDark, flex: 1 },
  link: { fontSize: 14, fontWeight: '600', color: COLORS.blue },
  primaryBtn: {
    backgroundColor: COLORS.blue,
    borderRadius: 8,
    paddingVertical: 13,
    alignItems: 'center',
    minHeight: 46,
    justifyContent: 'center',
  },
  btnDisabled: { opacity: 0.65 },
  primaryBtnText: { color: COLORS.white, fontSize: 16, fontWeight: '700' },
  dividerRow: { flexDirection: 'row', alignItems: 'center', gap: 10, marginVertical: 20 },
  divider: { flex: 1, height: 1, backgroundColor: COLORS.slateBorder },
  dividerText: { fontSize: 13, color: COLORS.slateText },
  oauthCol: { gap: 10 },
  oauthRow: { flexDirection: 'row', gap: 10 },
  oauthBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderWidth: 1,
    borderColor: COLORS.slateBorder,
    borderRadius: 8,
    paddingVertical: 11,
    backgroundColor: COLORS.white,
  },
  oauthDisabled: { opacity: 0.76 },
  mutedText: { color: COLORS.navy },
  googleG: { fontSize: 15, fontWeight: '900', color: COLORS.blue },
  linkedinIn: {
    fontSize: 12,
    fontWeight: '900',
    color: COLORS.white,
    backgroundColor: '#0A66C2',
    paddingHorizontal: 5,
    paddingVertical: 2,
    borderRadius: 4,
    overflow: 'hidden',
  },
  oauthText: { fontSize: 14, fontWeight: '600', color: COLORS.navy },
  switchRow: {
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    marginTop: 16,
  },
  switchText: { fontSize: 12.5, color: COLORS.slateText },
});
