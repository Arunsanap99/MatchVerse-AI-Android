import { Text } from '@/components/mv/Typography';
import { Sparkles } from 'lucide-react-native';
import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Circle } from 'react-native-svg';

import { COLORS } from '@/constants/mockData';

export function MatchPill({
  label,
  showIcon = label.includes('%'),
}: {
  label: string;
  showIcon?: boolean;
}) {
  return (
    <View style={styles.matchPill}>
      {showIcon && <Sparkles size={11} color={COLORS.greenText} strokeWidth={2.3} />}
      <Text style={styles.matchPillText}>{label}</Text>
    </View>
  );
}

export function StatusPill({
  label,
  tone = 'blue',
}: {
  label: string;
  tone?: 'blue' | 'green' | 'amber' | 'slate' | 'navy';
}) {
  const map = {
    blue: { bg: COLORS.blueSoft, fg: COLORS.blue },
    green: { bg: COLORS.greenBg, fg: COLORS.greenText },
    amber: { bg: COLORS.amberBg, fg: COLORS.amberText },
    slate: { bg: COLORS.slate, fg: COLORS.slateDark },
    navy: { bg: COLORS.navy, fg: COLORS.white },
  }[tone];
  return (
    <View style={[styles.statusPill, { backgroundColor: map.bg }]}>
      <Text style={[styles.statusPillText, { color: map.fg }]}>{label}</Text>
    </View>
  );
}

export function ToggleSwitch({
  disabled = false,
  value,
  onValueChange,
}: {
  value: boolean;
  onValueChange: (next: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <Pressable
      disabled={disabled}
      onPress={() => onValueChange(!value)}
      style={[styles.track, value ? styles.trackOn : styles.trackOff]}
      accessibilityRole="switch"
      accessibilityState={{ checked: value, disabled }}
    >
      <View style={[styles.thumb, value ? styles.thumbOn : styles.thumbOff]} />
    </Pressable>
  );
}

export function ProgressRing({
  percent,
  size = 56,
  strokeWidth = 6,
  color = COLORS.teal,
}: {
  percent: number;
  size?: number;
  strokeWidth?: number;
  color?: string;
}) {
  const r = (size - strokeWidth) / 2;
  const c = 2 * Math.PI * r;
  const offset = c * (1 - Math.max(0, Math.min(100, percent)) / 100);
  return (
    <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
      <Svg width={size} height={size} style={StyleSheet.absoluteFill}>
        <Circle cx={size / 2} cy={size / 2} r={r} stroke="#E2E8F0" strokeWidth={strokeWidth} fill="none" />
        <Circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          stroke={color}
          strokeWidth={strokeWidth}
          fill="none"
          strokeDasharray={`${c} ${c}`}
          strokeDashoffset={offset}
          strokeLinecap="round"
          rotation="-90"
          origin={`${size / 2}, ${size / 2}`}
        />
      </Svg>
      <Text style={[styles.ringText, { fontSize: size >= 56 ? 13 : 11 }]}>{percent}%</Text>
    </View>
  );
}

export function HorizontalSteps({
  activeIndex,
  labels = ['Applied', 'Review', 'Interview', 'Offer'],
  activeColor = COLORS.blue,
}: {
  activeIndex: number;
  labels?: string[];
  activeColor?: string;
}) {
  return (
    <View style={styles.stepsWrap}>
      <View style={styles.stepsLineRow}>
        {labels.map((label, idx) => {
          const done = idx <= activeIndex;
          return (
            <React.Fragment key={label}>
              <View
                style={[styles.stepDot, done ? { backgroundColor: activeColor } : styles.stepDotIdle]}
              />
              {idx < labels.length - 1 && (
                <View
                  style={[
                    styles.stepBar,
                    idx < activeIndex ? { backgroundColor: activeColor } : styles.stepBarIdle,
                  ]}
                />
              )}
            </React.Fragment>
          );
        })}
      </View>
      <View style={styles.stepLabelsRow}>
        {labels.map((label, idx) => (
          <Text
            key={label}
            style={[styles.stepLabel, idx === activeIndex && { color: COLORS.navy, fontWeight: '700' }]}
          >
            {label}
          </Text>
        ))}
      </View>
    </View>
  );
}

export function StickyFooter({ children }: { children: React.ReactNode }) {
  const insets = useSafeAreaInsets();
  return <View style={[styles.footer, { paddingBottom: Math.max(insets.bottom, 12) }]}>{children}</View>;
}

export function PrimaryButton({
  title,
  onPress,
  disabled = false,
  variant = 'primary',
  style,
}: {
  title: string;
  onPress: () => void;
  disabled?: boolean;
  variant?: 'primary' | 'outline' | 'navy' | 'danger';
  style?: object;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      accessibilityState={{ disabled }}
      onPress={onPress}
      style={[
        styles.btn,
        disabled && { opacity: 0.65 },
        variant === 'primary' && styles.btnPrimary,
        variant === 'navy' && styles.btnNavy,
        variant === 'outline' && styles.btnOutline,
        variant === 'danger' && styles.btnDanger,
        style,
      ]}
    >
      <Text
        style={[
          styles.btnText,
          variant === 'outline' && styles.btnOutlineText,
          variant === 'danger' && styles.btnDangerText,
        ]}
      >
        {title}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  matchPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#E6F9EE',
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 999,
  },
  matchPillText: {
    fontSize: 11.5,
    fontWeight: '700',
    color: '#15803D',
    fontVariant: ['tabular-nums'],
  },
  statusPill: {
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 999,
  },
  statusPillText: {
    fontSize: 11,
    fontWeight: '700',
  },
  track: {
    width: 44,
    height: 24,
    borderRadius: 12,
    padding: 2,
    justifyContent: 'center',
  },
  trackOn: { backgroundColor: COLORS.blue },
  trackOff: { backgroundColor: '#CBD5E1' },
  thumb: {
    width: 20,
    height: 20,
    borderRadius: 10,
    backgroundColor: COLORS.white,
  },
  thumbOn: { alignSelf: 'flex-end' },
  thumbOff: { alignSelf: 'flex-start' },
  ringText: {
    fontWeight: '800',
    color: COLORS.navy,
  },
  stepsWrap: {
    marginVertical: 8,
  },
  stepsLineRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 8,
  },
  stepDot: {
    width: 10,
    height: 10,
    borderRadius: 5,
  },
  stepDotIdle: {
    backgroundColor: '#CBD5E1',
  },
  stepBar: {
    flex: 1,
    height: 2.5,
  },
  stepBarIdle: {
    backgroundColor: '#E2E8F0',
  },
  stepLabelsRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginTop: 5,
  },
  stepLabel: {
    fontSize: 10,
    color: COLORS.slateText,
    fontWeight: '500',
  },
  footer: {
    backgroundColor: COLORS.white,
    borderTopWidth: 1,
    borderTopColor: COLORS.slateBorder,
    paddingHorizontal: 16,
    paddingTop: 12,
  },
  btn: {
    minHeight: 48,
    borderRadius: 7,
    paddingVertical: 12,
    paddingHorizontal: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  btnPrimary: { backgroundColor: COLORS.blue },
  btnNavy: { backgroundColor: COLORS.navy },
  btnOutline: {
    backgroundColor: COLORS.white,
    borderWidth: 1,
    borderColor: COLORS.slateBorder,
  },
  btnDanger: {
    backgroundColor: COLORS.white,
    borderWidth: 1,
    borderColor: '#FECACA',
  },
  btnText: {
    fontSize: 15,
    fontWeight: '600',
    color: COLORS.white,
  },
  btnOutlineText: {
    color: COLORS.navy,
  },
  btnDangerText: {
    color: COLORS.redText,
  },
});
