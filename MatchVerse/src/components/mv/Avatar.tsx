import React from 'react';
import { StyleSheet, View } from 'react-native';
import Svg, { Circle, Defs, LinearGradient, Path, Rect, Stop } from 'react-native-svg';

interface AvatarProps {
  size?: number;
  variant?: 'sarah' | 'marcus';
}

export function Avatar({ size = 34, variant = 'sarah' }: AvatarProps) {
  const isSarah = variant === 'sarah';
  return (
    <View style={[styles.wrap, { width: size, height: size, borderRadius: size / 2 }]}>
      <Svg width={size} height={size} viewBox="0 0 64 64">
        <Defs>
          <LinearGradient
            id={`avBg-${variant}`}
            x1="0"
            y1="0"
            x2="64"
            y2="64"
            gradientUnits="userSpaceOnUse"
          >
            <Stop offset="0" stopColor={isSarah ? '#DBEAFE' : '#E2E8F0'} />
            <Stop offset="1" stopColor={isSarah ? '#CCFBF1' : '#CBD5E1'} />
          </LinearGradient>
        </Defs>
        <Rect width="64" height="64" fill={`url(#avBg-${variant})`} />
        {isSarah ? (
          <>
            <Path d="M18 32C18 19 24 12 32 12C40 12 46 19 46 32V42H18V32Z" fill="#334155" />
            <Circle cx="32" cy="27" r="10" fill="#F1C2A5" />
            <Path d="M22 25C25 19 37 19 42 25C41 18 36 14 32 14C26 14 22 19 22 25Z" fill="#1E293B" />
            <Path d="M14 64C15 48 22 41 32 41C42 41 49 48 50 64H14Z" fill="#1E3A8A" />
            <Path d="M27 41L32 49L37 41" fill="#FFFFFF" />
          </>
        ) : (
          <>
            <Circle cx="32" cy="25" r="10.5" fill="#E8B89A" />
            <Path d="M21 22C23 14 41 14 43 22C41 16 25 16 21 22Z" fill="#1E293B" />
            <Path d="M13 64C14 48 22 40 32 40C42 40 50 48 51 64H13Z" fill="#0F172A" />
            <Path d="M26 40L32 48L38 40" fill="#FFFFFF" />
          </>
        )}
      </Svg>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    overflow: 'hidden',
    borderWidth: 1.5,
    borderColor: '#FFFFFF',
    backgroundColor: '#E2E8F0',
  },
});
