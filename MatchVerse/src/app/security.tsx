import {Contact} from '@/components/mv/Contact';
import { Text, TextInput } from '@/components/mv/Typography';
import { Eye, EyeOff, Smartphone } from 'lucide-react-native';
import React, { useState } from 'react';
import { Alert, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { BackHeader } from '@/components/mv/AppHeader';
import { PrimaryButton, StatusPill, ToggleSwitch } from '@/components/mv/Primitives';
import { COLORS } from '@/constants/mockData';
import { useAuth } from '@/providers/AuthProvider';

export default function PasswordSecurityScreen() {
  const { updatePassword, signOutOtherDevices, user } = useAuth();
  const [show, setShow] = useState(false);
  const [saving, setSaving] = useState(false);
  const [signingOutOthers, setSigningOutOthers] = useState(false);
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  const handleUpdatePassword = async () => {
    if (newPassword.length < 8 || !/\d/.test(newPassword) || !/[^A-Za-z0-9]/.test(newPassword)) {
      Alert.alert('Invalid Password', 'Use at least 8 characters, including a number and a symbol.');
      return;
    }
    if (newPassword !== confirmPassword) {
      Alert.alert('Mismatch', 'New password and confirmation do not match.');
      return;
    }
    setSaving(true);
    try {
      const res = await updatePassword(newPassword);
      if (res.error) {
        Alert.alert('Update Failed', res.error);
        return;
      }
      setNewPassword('');
      setConfirmPassword('');
      Alert.alert('Password Updated', 'Your password has been updated.');
    } finally {
      setSaving(false);
    }
  };

  const handleSignOutOthers = async () => {
    setSigningOutOthers(true);
    try {
      const res = await signOutOtherDevices();
      if (res.error) {
        Alert.alert('Request Failed', res.error);
        return;
      }
      Alert.alert('Sessions Revoked', 'All other active sessions have been signed out.');
    } finally {
      setSigningOutOthers(false);
    }
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <BackHeader title="Password & 2FA" right={<StatusPill label="Email Auth" tone="green" />} />

      <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
        <View style={styles.card}>
          <Text style={styles.cardTitle}>Change Password</Text>
          <Text style={styles.label}>{user?.email}</Text>
          <View style={{ gap: 4 }}>
            <Text style={styles.label}>New Password</Text>
            <View style={styles.inputRow}>
              <TextInput
                style={styles.input}
                value={newPassword}
                onChangeText={setNewPassword}
                secureTextEntry={!show}
                autoCapitalize="none"
                placeholder="Minimum 8 characters"
                placeholderTextColor="#94A3B8"
              />
              <Pressable onPress={() => setShow((v) => !v)}>
                {show ? (
                  <EyeOff size={15} color={COLORS.slateText} />
                ) : (
                  <Eye size={15} color={COLORS.slateText} />
                )}
              </Pressable>
            </View>
          </View>
          <View style={{ gap: 4 }}>
            <Text style={styles.label}>Confirm New Password</Text>
            <View style={styles.inputRow}>
              <TextInput
                style={styles.input}
                value={confirmPassword}
                onChangeText={setConfirmPassword}
                secureTextEntry={!show}
                autoCapitalize="none"
                placeholder="Re-enter new password"
                placeholderTextColor="#94A3B8"
              />
            </View>
          </View>
          <PrimaryButton
            title={saving ? 'Updating...' : 'Update Password'}
            onPress={handleUpdatePassword}
            style={{ marginTop: 6 }}
          />
        </View>

        <View style={styles.card}>
          <View style={styles.titleRow}>
            <Text style={styles.cardTitle}>Two-Factor Authentication</Text>
            <StatusPill label="Unavailable" tone="slate" />
          </View>
          <Text style={styles.unavailableNote}>Two-factor and biometric sign-in are unavailable.</Text>
          <View style={[styles.row, styles.disabledRow]}>
            <View style={{ flex: 1 }}>
              <Text style={styles.rowTitle}>Authenticator App</Text>
              <Text style={styles.rowSub}>Unavailable</Text>
            </View>
            <ToggleSwitch disabled value={false} onValueChange={() => {}} />
          </View>
          <View style={[styles.row, styles.disabledRow]}>
            <View style={{ flex: 1 }}>
              <Text style={styles.rowTitle}>SMS Verification</Text>
              <Text style={styles.rowSub}>Unavailable</Text>
            </View>
            <ToggleSwitch disabled value={false} onValueChange={() => {}} />
          </View>
          <View style={[styles.row, styles.disabledRow]}>
            <View style={{ flex: 1 }}>
              <Text style={styles.rowTitle}>Biometric Quick Unlock</Text>
              <Text style={styles.rowSub}>Unavailable</Text>
            </View>
            <ToggleSwitch disabled value={false} onValueChange={() => {}} />
          </View>
        </View>

        <View style={styles.card}>
          <Text style={styles.cardTitle}>Active Sessions</Text>
          <View style={styles.row}>
            <Smartphone size={18} color={COLORS.navy} />
            <View style={{ flex: 1 }}>
              <Text style={styles.rowTitle}>{user?.email ?? 'Signed-in account'}</Text>
              <Text style={styles.rowSub}>Current session</Text>
            </View>
            <Text style={styles.thisDevice}>This device</Text>
          </View>
        </View>

        <PrimaryButton
          title={signingOutOthers ? 'Signing out...' : 'Sign Out Other Devices'}
          variant="outline"
          onPress={handleSignOutOthers}
        />
        <Contact topic="security" />
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: COLORS.canvas },
  scroll: { padding: 16, gap: 12, paddingBottom: 32 },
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
  titleRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  cardTitle: { fontSize: 13.5, fontWeight: '700', color: COLORS.navy },
  unavailableNote: { fontSize: 11.5, color: COLORS.slateText },
  label: { fontSize: 11.5, color: COLORS.slateText, fontWeight: '600' },
  inputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: COLORS.slateBorder,
    borderRadius: 8,
    paddingHorizontal: 12,
    height: 40,
    backgroundColor: COLORS.canvas,
  },
  input: { flex: 1, fontSize: 13, color: COLORS.navy },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 6,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.slate,
  },
  disabledRow: { opacity: 0.55 },
  rowTitle: { fontSize: 13, fontWeight: '700', color: COLORS.navy },
  rowSub: { fontSize: 11.5, color: COLORS.slateText },
  thisDevice: { fontSize: 11.5, fontWeight: '700', color: COLORS.greenText },
});
