import { useAuth } from '@/providers/AuthProvider';
import { getSupabaseClient } from '@/lib/supabase';
import { useFocusEffect , router, usePathname } from 'expo-router';
import { Text } from '@/components/mv/Typography';
import { ArrowLeft, Bell, Download } from 'lucide-react-native';
import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { Avatar } from '@/components/mv/Avatar';
import { BrandLogo } from '@/components/mv/BrandLogo';
import { useAvailableAppUpdate } from '@/components/mv/UpdateCard';
import { COLORS } from '@/constants/mockData';

function HeaderUpdateButton() {
  const { release: availableUpdate } = useAvailableAppUpdate();
  if (!availableUpdate) return null;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Update available ${availableUpdate.version}`}
      onPress={() => router.push('/app-update' as import('expo-router').Href)}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
        backgroundColor: COLORS.blue,
        paddingHorizontal: 10,
        paddingVertical: 5,
        borderRadius: 14,
      }}
      hitSlop={6}
    >
      <Download size={12} color="white" strokeWidth={2.2} />
      <Text style={{ fontSize: 11, fontWeight: '700', color: 'white' }}>Update</Text>
    </Pressable>
  );
}

export function BrandHeader({ showAvatar = true }: { showAvatar?: boolean }) {
  const { user } = useAuth();
  const [count, set] = React.useState(0);
  useFocusEffect(
    React.useCallback(() => {
      if (!user) return;
      let live = true;
      const db = getSupabaseClient();
      const refresh = async () => {
        const r = await db
          .from('notifications')
          .select('id', { count: 'exact', head: true })
          .eq('user_id', user.id)
          .eq('read', false);
        if (live && !r.error) set(r.count || 0);
      };
      void refresh();
      const channel = db
        .channel('unread-' + user.id + '-' + Math.random())
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'notifications', filter: 'user_id=eq.' + user.id },
          () => void refresh(),
        )
        .subscribe();
      return () => {
        live = false;
        void db.removeChannel(channel);
      };
    }, [user]),
  );
  const home = usePathname() === '/home';
  return (
    <View style={styles.brandHeader}>
      <Pressable onPress={() => router.push('/home')} hitSlop={8}>
        <BrandLogo size={26} withWordmark />
      </Pressable>
      <View style={[styles.rightRow, home && { flexDirection: 'row-reverse' }]}>
        {home && <HeaderUpdateButton />}
        {showAvatar && (
          <Pressable onPress={() => router.push('/profile')} hitSlop={8}>
            <Avatar size={26} />
          </Pressable>
        )}
        <Pressable style={styles.iconBtn} onPress={() => router.push('/notifications')} hitSlop={8}>
          {!!user && count > 0 && (
            <View
              style={{
                position: 'absolute',
                right: -4,
                top: -5,
                zIndex: 2,
                backgroundColor: COLORS.blue,
                borderRadius: 10,
                minWidth: 17,
                padding: 2,
              }}
            >
              <Text style={{ fontSize: 10, textAlign: 'center', color: 'white' }}>
                {count > 99 ? '99+' : count}
              </Text>
            </View>
          )}
          <Bell size={19} color={COLORS.navy} strokeWidth={1.7} />
        </Pressable>
      </View>
    </View>
  );
}

export function BackHeader({
  title,
  right,
  onBack,
  subtitle,
}: {
  title: string;
  right?: React.ReactNode;
  onBack?: () => void;
  subtitle?: string;
}) {
  return (
    <View style={styles.backHeader}>
      <Pressable
        style={styles.backBtn}
        onPress={() => {
          if (onBack) {
            onBack();
          } else if (router.canGoBack()) {
            router.back();
          } else {
            router.replace('/home');
          }
        }}
        hitSlop={10}
      >
        <ArrowLeft size={21} color={COLORS.navy} strokeWidth={2.2} />
      </Pressable>
      <View style={styles.titleWrap}>
        <Text style={styles.title} numberOfLines={1}>
          {title}
        </Text>
        {subtitle ? (
          <Text style={styles.subtitle} numberOfLines={1}>
            {subtitle}
          </Text>
        ) : null}
      </View>
      <View style={styles.rightSlot}>{right}</View>
    </View>
  );
}

const styles = StyleSheet.create({
  brandHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
    paddingVertical: 9,
    backgroundColor: COLORS.white,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.slate,
  },
  rightRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  iconBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: COLORS.white,
  },
  dot: {
    position: 'absolute',
    top: 7,
    right: 8,
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: COLORS.blue,
  },
  backHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
    backgroundColor: COLORS.white,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.slate,
    minHeight: 52,
  },
  backBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  titleWrap: {
    flex: 1,
    alignItems: 'center',
    paddingHorizontal: 8,
  },
  title: {
    fontSize: 17,
    fontWeight: '700',
    color: COLORS.navy,
  },
  subtitle: {
    fontSize: 11,
    color: COLORS.slateText,
    marginTop: 1,
  },
  rightSlot: {
    minWidth: 36,
    alignItems: 'flex-end',
    justifyContent: 'center',
  },
});
