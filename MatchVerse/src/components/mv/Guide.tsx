import { Text } from '@/components/mv/Typography';
import React from 'react';
import { Image, View, Pressable, ScrollView, StyleSheet } from 'react-native';
import { COLORS as C } from '@/constants/mockData';
export const ui = StyleSheet.create({
  box: {
    padding: 14,
    gap: 10,
    backgroundColor: 'white',
    borderWidth: 1,
    borderColor: C.slateBorder,
    borderRadius: 10,
    elevation: 1,
    shadowColor: '#172554',
    shadowOpacity: 0.065,
    shadowRadius: 6,
    shadowOffset: { height: 2, width: 0 },
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  heading: { fontSize: 21, fontWeight: '800', letterSpacing: -0.6, color: C.navy },
  title: { fontSize: 15, fontWeight: '700', color: C.navy },
  muted: { fontSize: 13, color: C.slateText, lineHeight: 19 },
  link: { color: C.blue, fontSize: 13, fontWeight: '600' },
  field: {
    minHeight: 44,
    borderRadius: 9,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    backgroundColor: 'white',
    paddingHorizontal: 12,
    color: C.navy,
    fontSize: 14,
  },
  footer: {
    padding: 16,
    paddingVertical: 12,
    backgroundColor: 'white',
    borderTopWidth: 1,
    borderColor: C.slateBorder,
  },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 7 },
});
export function Mark({ name, size = 36 }: { name: string; size?: number }) {
  const key = name.trim().toLowerCase();
  const logo =
    key === 'google'
      ? require('../../../assets/google.png')
      : key === 'stripe'
        ? require('../../../assets/stripe.png')
        : null;
  if (logo)
    return (
      <View
        style={{
          height: size,
          width: size,
          alignItems: 'center',
          justifyContent: 'center',
          borderRadius: 7,
          backgroundColor: 'white',
          borderWidth: 1,
          borderColor: C.slateBorder,
        }}
      >
        <Image source={logo} style={{ height: size * 0.76, width: size * 0.76 }} />
      </View>
    );

  const color = ['#4F46E5', '#0F766E', '#2563EB', '#BE185D', '#0F172A'][name.length % 5];
  return (
    <View
      style={{
        backgroundColor: color + '12',
        borderRadius: 10,
        width: size,
        height: size,
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <Text style={{ fontSize: size * 0.5, color, fontWeight: '800' }}>
        {name.trim()[0]?.toUpperCase()}
      </Text>
    </View>
  );
}
export function Role({ name, company, sub }: { name: string; company: string; sub?: string | null }) {
  return (
    <View style={ui.row}>
      <Mark name={company} />
      <View style={{ flex: 1, gap: 3 }}>
        <Text style={ui.title}>{name}</Text>
        <Text style={ui.muted}>{[company, sub].filter(Boolean).join('  ·  ')}</Text>
      </View>
    </View>
  );
}
export function Choices({
  labels,
  index,
  onChange,
}: {
  labels: string[];
  index: number;
  onChange: (i: number) => void;
}) {
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      style={{ flexGrow: 0, flexShrink: 0, minHeight: 42 }}
      contentContainerStyle={{ gap: 7, paddingVertical: 4 }}
    >
      {labels.map((x, i) => (
        <Pressable
          accessibilityRole="tab"
          accessibilityState={{ selected: i === index }}
          key={x}
          onPress={() => onChange(i)}
          style={{
            borderRadius: 24,
            backgroundColor: i === index ? C.navy : C.white,
            borderWidth: 1,
            borderColor: i === index ? C.navy : C.slateBorder,
            paddingHorizontal: 11,
            paddingVertical: 7,
          }}
        >
          <Text style={{ fontSize: 12, fontWeight: '500', color: i === index ? 'white' : C.navy }}>
            {x}
          </Text>
        </Pressable>
      ))}
    </ScrollView>
  );
}
export function Tags({ items, green = false }: { items: string[]; green?: boolean }) {
  return (
    <View style={ui.wrap}>
      {[...new Set(items)].map((t) => (
        <Text
          key={t}
          style={{
            fontSize: 12,
            fontWeight: '500',
            paddingHorizontal: 10,
            paddingVertical: 5,
            borderRadius: 15,
            color: green ? C.greenText : C.navyMuted,
            backgroundColor: green ? C.greenBg : C.slate,
          }}
        >
          {t}
        </Text>
      ))}
    </View>
  );
}
export function Meter({ label, score }: { label: string; score: number }) {
  return (
    <View style={{ gap: 6 }}>
      <View style={ui.row}>
        <Text style={[ui.muted, { flex: 1 }]}>{label}</Text>
        <Text style={ui.link}>{score}%</Text>
      </View>
      <View style={{ height: 7, borderRadius: 5, backgroundColor: C.slate }}>
        <View
          style={{
            width: (score + '%') as `${number}%`,
            height: 7,
            borderRadius: 5,
            backgroundColor: score >= 75 ? C.teal : C.blue,
          }}
        />
      </View>
    </View>
  );
}
export function Timeline({ stage }: { stage: string }) {
  const selected = ['applied', 'screening', 'interview', 'offer'].indexOf(stage);
  if (selected < 0) return null;
  return (
    <View style={{ flexDirection: 'row', paddingVertical: 6 }}>
      {['Applied', 'Review', 'Interview', 'Offer'].map((name, i) => (
        <View key={name} style={{ alignItems: 'center', flex: 1, gap: 6 }}>
          <View
            style={{
              position: 'absolute',
              height: 2,
              top: 5,
              left: '50%',
              opacity: i === 3 ? 0 : 1,
              width: '100%',
              backgroundColor: i < selected ? C.blue : C.slateBorder,
            }}
          />
          <View
            style={{
              width: 12,
              height: 12,
              borderRadius: 8,
              borderWidth: 2,
              borderColor: i === selected ? C.blue : 'white',
              backgroundColor: i === selected ? 'white' : i < selected ? C.blue : '#CBD5E1',
            }}
          />
          <Text style={{ fontSize: 11, color: i === selected ? C.blue : C.slateText }}>{name}</Text>
        </View>
      ))}
    </View>
  );
}
