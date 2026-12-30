import { Text } from '@/components/mv/Typography';
import { router } from 'expo-router';
import { Briefcase, Users, ClipboardCheck, Home, CircleUserRound } from 'lucide-react-native';
import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { COLORS } from '@/constants/mockData';

export type NavTab = 'jobs' | 'home' | 'matches' | 'applied' | 'profile' | 'neutral';

export function BottomNav({ active }: { active: NavTab }) {
  const insets = useSafeAreaInsets();
  const items: { key: Exclude<NavTab, 'neutral'>; label: string; route: string; Icon: typeof Home }[] = [
    { key: 'home', label: 'Home', route: '/home', Icon: Home },
    { key:'jobs',label:'Jobs',route:'/jobs',Icon:Briefcase },
    { key: 'matches', label: 'Matches', route: '/matches', Icon: Users },
    { key: 'applied', label: 'Applied', route: '/applications', Icon: ClipboardCheck },
    { key: 'profile', label: 'Profile', route: '/profile', Icon: CircleUserRound },
  ];

  return (
    <View style={[styles.bar, { paddingBottom: Math.max(insets.bottom, 10) }]}>
      {items.map(({ key, label, route, Icon }) => {
        const isActive = active === key;
        return (
          <Pressable
            key={key}
            style={styles.tab}
            onPress={() => {
              if (isActive) return;
              // Use replace for top-level bottom nav tabs so Expo Router Stack never accumulates
              // duplicate screens or detaches Android Fragments into a blank grey screen.
              router.replace(route as never);
            }}
            hitSlop={8}
          >
            <Icon
              size={21}
              fill={isActive && key === 'home' ? COLORS.blue : 'none'}
              color={isActive ? COLORS.blue : '#64748B'}
              strokeWidth={isActive ? 2.2 : 1.65}
            />
            <Text style={[styles.label, isActive && styles.activeLabel]}>{label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: 'row',
    backgroundColor: COLORS.white,
    borderTopWidth: 1,
    borderTopColor: COLORS.slateBorder,
    paddingTop: 10,
    paddingHorizontal: 8,
  },
  tab: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 3,
  },
  label: {
    fontSize: 10.5,
    color: '#64748B',
    fontWeight: '500',
  },
  activeLabel: {
    color: COLORS.blue,
    fontWeight: '600',
  },
});
