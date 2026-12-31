import { Text } from '@/components/mv/Typography';
import React from 'react';
import { View, Pressable, ScrollView } from 'react-native';
import { Image } from 'expo-image';
import { COLORS as C } from '@/constants/mockData';
import { letterTileStyle, useCompanyBrand } from '@/providers/CompanyBrandProvider';
import { ui } from './ui';
export { ui } from './ui';
export const Mark = React.memo(function Mark({
  name,
  size = 36,
  company,
  companyId,
  applyUrl,
}: {
  name: string;
  size?: number;
  company?: { logo_url?: string | null; website?: string | null } | null;
  companyId?: string | null;
  applyUrl?: string | null;
}) {
  const { logoUrl, markFailed } = useCompanyBrand(companyId, name, applyUrl, company?.logo_url);
  const tile = letterTileStyle(name);
  const radius = Math.max(7, Math.round(size * 0.22));

  if (logoUrl) {
    return (
      <View
        style={{
          height: size,
          width: size,
          flexShrink: 0,
          alignItems: 'center',
          justifyContent: 'center',
          borderRadius: radius,
          backgroundColor: '#FFFFFF',
          borderWidth: 1,
          borderColor: C.slateBorder,
          overflow: 'hidden',
        }}
      >
        <Image
          contentFit="contain"
          cachePolicy="memory-disk"
          recyclingKey={logoUrl}
          transition={0}
          accessibilityLabel={name}
          onError={() => markFailed(logoUrl)}
          source={{ uri: logoUrl }}
          style={{ height: size * 0.78, width: size * 0.78 }}
        />
      </View>
    );
  }

  return (
    <View
      accessibilityLabel={name}
      style={{
        height: size,
        width: size,
        flexShrink: 0,
        alignItems: 'center',
        justifyContent: 'center',
        borderRadius: radius,
        backgroundColor: tile.bg,
        borderWidth: 1,
        borderColor: tile.border,
      }}
    >
      <Text
        style={{
          fontSize: Math.round(size * 0.44),
          color: tile.fg,
          fontWeight: '800',
          includeFontPadding: false,
        }}
      >
        {tile.letter}
      </Text>
    </View>
  );
});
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
