import { nativeBuildVersion } from 'expo-application';
import Constants from 'expo-constants';
import * as SecureStore from 'expo-secure-store';
import * as Device from 'expo-device';
import { AndroidImportance } from 'expo-notifications';
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';

import { getSupabaseClient, isSupabaseConfigured } from '@/lib/supabase';

export async function registerExpoPushToken(userId: string): Promise<string | null> {
  if (!isSupabaseConfigured) throw Error('Sign in to register notifications.');
  if (!Device.isDevice || Platform.OS === 'web')
    throw Error('Notification registration needs a physical mobile device.');

  const projectId = Constants.easConfig?.projectId || Constants.expoConfig?.extra?.eas?.projectId;
  if (!projectId) throw Error('Push notifications require a configured EAS project.');
  if (Platform.OS === 'android')
    await Notifications.setNotificationChannelAsync('default', {
      name: 'MatchVerse',
      importance: AndroidImportance.HIGH,
    });
  const { status: existingStatus } = await Notifications.getPermissionsAsync();
  let finalStatus = existingStatus;
  if (existingStatus !== 'granted') {
    const { status } = await Notifications.requestPermissionsAsync();
    finalStatus = status;
  }
  if (finalStatus !== 'granted') {
    throw Error('Notification permission denied. Enable notifications in device settings.');
  }

  const tokenData = await Notifications.getExpoPushTokenAsync({ projectId });
  const pushToken = tokenData.data;
  if (!pushToken) return null;

  const platform = Platform.OS === 'ios' ? 'ios' : 'android';
  const appVersionCode = Number(nativeBuildVersion);
  const baseRow = { user_id: userId, platform, push_token: pushToken, enabled: true };
  const extRow = {
    ...baseRow,
    ...(Number.isSafeInteger(appVersionCode) && appVersionCode > 0 ? { app_version_code: appVersionCode } : {}),
    last_seen_at: new Date().toISOString(),
  };
  let { error } = await getSupabaseClient()
    .from('user_devices')
    .upsert(extRow, { onConflict: 'push_token' });
  if (error && /app_version_code|last_seen_at/i.test(error.message || '')) {
    ({ error } = await getSupabaseClient()
      .from('user_devices')
      .upsert(baseRow, { onConflict: 'push_token' }));
  }

  if (error) throw Error(error.message);
  await SecureStore.setItemAsync('mv-device', pushToken);
  return pushToken;
}

export async function detachPush() {
  if (Platform.OS === 'web') return;
  const token = await SecureStore.getItemAsync('mv-device');
  if (!token) return;
  const { error } = await getSupabaseClient().from('user_devices').delete().eq('push_token', token);
  if (!error) await SecureStore.deleteItemAsync('mv-device');
}
