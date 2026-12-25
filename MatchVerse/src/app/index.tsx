import { Text } from '@/components/mv/Typography';
import { router } from 'expo-router';
import React, { useEffect, useState } from 'react';
import { Animated, Pressable, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { BrandLogo } from '@/components/mv/BrandLogo';
import { COLORS, VERSION } from '@/constants/mockData';
import { useAuth } from '@/providers/AuthProvider';

export default function SplashScreenView() {
  const { loading } = useAuth();
  const [progress] = useState(() => new Animated.Value(0.45));

  useEffect(() => {
    const anim = Animated.timing(progress, {
      toValue: 1,
      duration: 1400,
      useNativeDriver: false,
    });
    anim.start();
    return () => {
      anim.stop();
    };
  }, [progress]);

  useEffect(() => {
    if (loading) return;
    const timer = setTimeout(() => {
      router.replace('/home');
    }, 1200);
    return () => clearTimeout(timer);
  }, [loading]);

  const width = progress.interpolate({
    inputRange: [0, 1],
    outputRange: ['0%', '100%'],
  });

  const handleContinue = () => {
    if (loading) return;
    router.replace('/home');
  };

  return (
    <SafeAreaView style={styles.container}>
      <Pressable style={styles.center} onPress={handleContinue}>
        <BrandLogo size={76} badge withWordmark subtitle="AI-Powered Career Matching" />
      </Pressable>

      <View style={styles.footer}>
        <View style={styles.track}>
          <Animated.View style={[styles.fill, { width }]} />
        </View>
        <Text style={styles.loadingText}>
          {loading ? 'Restoring session...' : 'Preparing your matches...'}
        </Text>
        <Text style={styles.version}>{VERSION}</Text>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: COLORS.white,
    justifyContent: 'space-between',
    paddingHorizontal: 32,
  },
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  footer: {
    alignItems: 'center',
    paddingBottom: 38,
    gap: 10,
  },
  track: {
    width: 238,
    height: 7,
    borderRadius: 99,
    backgroundColor: COLORS.slate,
    overflow: 'hidden',
  },
  fill: {
    height: '100%',
    borderRadius: 99,
    backgroundColor: COLORS.blue,
  },
  loadingText: {
    fontSize: 12,
    color: COLORS.slateText,
    fontWeight: '500',
  },
  version: {
    fontSize: 12,
    color: '#94A3B8',
    fontWeight: '600',
    marginTop: 19,
  },
});
