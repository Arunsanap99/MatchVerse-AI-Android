import { ui } from './Guide';
import { COLORS as C } from '@/constants/mockData';
import { useCallback, useRef, useState } from 'react';
import { Animated, AppState, Image, Linking, Pressable, View, useWindowDimensions } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useFocusEffect } from 'expo-router';
import { getSupabaseClient } from '@/lib/supabase';
import { Text } from './Typography';
import { ExternalLink, Pause, Play } from 'lucide-react-native';

type Slot = 'home' | 'profile' | 'interview' | 'resume';
export type Campaign = {
  id: string;
  title: string;
  body: string;
  cta: string;
  destination: string;
  duration: number;
  creative: string;
  image_path: string | null;
  ends_at: string | null;
};
const topics = [
  ['AI Career Advisor', 'Personalized Learning Roadmaps', require('../../../assets/hero/jobs.png')],
  ['DSA and Coding Practice', 'AI Study Assistant', require('../../../assets/hero/graduate.png')],
  ['AI Resume Builder', 'Professional Portfolio Builder', require('../../../assets/hero/resume.png')],
  ['AI Mock Interviews', 'Placement Preparation', require('../../../assets/hero/interview.png')],
] as const;
const official = 'https://skillverse.web.app';
function valid(b: Campaign) {
  return b.creative === 'skillverse'
    ? b.destination === official
    : /^https:\/\/([a-z0-9-]+\.)+[a-z]{2,63}(\/[^\s\\]*)?$/i.test(b.destination);
}
let identity: Promise<string> | undefined;
async function installation() {
  const key = 'campaign-install-v1';
  const existing = await AsyncStorage.getItem(key);
  if (existing) return existing;
  // Anonymous local analytics identifier only. Never used for authentication.
  const id = 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (x) =>
    (((Math.random() * 16) & (x === 'x' ? 15 : 3)) | (x === 'x' ? 0 : 8)).toString(16),
  );
  await AsyncStorage.setItem(key, id);
  return id;
}
export async function track(b: Pick<Campaign, 'id'>, slot: Slot, tapped: boolean) {
  try {
    const device = await (identity ??= installation());
    const { error } = await getSupabaseClient().rpc('campaign_event', {
      campaign: b.id,
      device,
      slot,
      tapped,
    });
    if (error) console.warn('Campaign event unavailable', error.code);
  } catch {
    identity = undefined;
    console.warn('Campaign event unavailable');
  }
}
export function useCampaigns(slot: Slot) {
  const [rows, set] = useState<Campaign[]>([]);
  useFocusEffect(
    useCallback(() => {
      let active = true,
        busy = false;
      async function refresh() {
        if (busy || AppState.currentState === 'background') return;
        busy = true;
        try {
          const result = await getSupabaseClient()
            .from('promotions')
            .select('id,title,body,cta,destination,duration,creative,image_path,ends_at')
            .contains('placements', [slot])
            .order('priority', { ascending: false })
            .order('starts_at', { ascending: false })
            .order('id')
            .limit(12);
          if (active && !result.error) {
            const next = (result.data || []).filter(valid);
            set((old) => (JSON.stringify(old) === JSON.stringify(next) ? old : next));
          }
        } catch {
          console.warn('Campaign refresh unavailable');
        } finally {
          busy = false;
        }
      }
      void refresh();
      const timer = setInterval(() => {
        set((old) =>
          old.some((x) => x.ends_at && Date.parse(x.ends_at) <= Date.now())
            ? old.filter((x) => !x.ends_at || Date.parse(x.ends_at) > Date.now())
            : old,
        );
        void refresh();
      }, 30000);
      return () => {
        active = false;
        clearInterval(timer);
      };
    }, [slot]),
  );
  return rows;
}
export async function visitCampaign(b: Campaign, slot: Slot) {
  if (!valid(b) || (b.ends_at && Date.parse(b.ends_at) <= Date.now())) throw Error('Inactive');
  await Linking.openURL(b.destination);
  void track(b, slot, true);
}
export function Promotion({ slot }: { slot: Exclude<Slot, 'home'> }) {
  const rows = useCampaigns(slot);
  const [index, pick] = useState(0),
    [paused, pause] = useState(false),
    [failed, fail] = useState(false);
  const root = useRef<React.ComponentRef<typeof View>>(null),
    [opacity] = useState(() => new Animated.Value(1));
  const { height, width } = useWindowDimensions();
  const slides = rows.map((b) => ({ b, topic: slot === 'resume' ? 2 : slot === 'interview' ? 3 : 0 }));
  const current = slides[index % slides.length],
    b = current?.b,
    count = slides.length;
  useFocusEffect(
    useCallback(() => {
      if (!b) return;
      let active = true,
        seen = false,
        elapsed = 0;
      fail(false);
      Animated.timing(opacity, { toValue: 1, duration: 230, useNativeDriver: true }).start();
      const tick = setInterval(() => {
        if (AppState.currentState !== 'active') return;
        root.current?.measureInWindow((x, y, w, h) => {
          if (!active || w <= 0 || h <= 0 || Math.min(height, y + h) - Math.max(y, 0) < h * 0.5) {
            elapsed = 0;
            return;
          }
          elapsed += 500;
          if (!seen && elapsed >= 1000) {
            seen = true;
            void track(b, slot, false);
          }
          if (!paused && count > 1 && elapsed >= b.duration * 1000) {
            clearInterval(tick);
            Animated.timing(opacity, { toValue: 0, duration: 160, useNativeDriver: true }).start(
              ({ finished }) => {
                if (active && finished) {
                  pick((index + 1) % count);
                }
              },
            );
          }
        });
      }, 500);
      return () => {
        active = false;
        clearInterval(tick);
      };
    }, [b, index, count, height, paused, opacity, slot]),
  );
  if (!b) return null;
  const branded = b.creative === 'skillverse',
    topic = topics[Math.max(0, current.topic)];
  const intro = current.topic === -1 || !branded || !!b.image_path;
  const url = b.image_path
    ? getSupabaseClient().storage.from('campaign-media').getPublicUrl(b.image_path).data.publicUrl
    : null;
  const open = async () => {
    if (!valid(b) || (b.ends_at && Date.parse(b.ends_at) <= Date.now())) return;
    try {
      await visitCampaign(b, slot);
    } catch {
      fail(true);
    }
  };
  const standard = branded && b.cta === 'Explore SkillVerse AI \u2014 Free to Get Started';
  const compact = width < 355;
  const headline = intro ? b.title : topic[0];
  const subtitle = intro ? b.body : topic[1];
  const defaultCopy =
    branded &&
    b.title === 'Your Career Starts with the Right Skills.' &&
    b.body === 'Learn, Practice, Prepare and Get Hired with SkillVerse AI.';
  return (
    <View
      ref={root}
      collapsable={false}
      style={[
        ui.box,
        {
          padding: 0,
          gap: 0,
          borderRadius: 17,
          overflow: 'hidden',
          borderColor: C.blueBorder,
          backgroundColor: '#F1F7FF',
        },
      ]}
    >
      <Pressable
        accessibilityRole="link"
        accessibilityLabel={[branded ? 'SkillVerse AI' : '', headline, subtitle, b.cta].join('. ')}
        onPress={open}
        style={({ pressed }) => ({
          paddingHorizontal: compact ? 9 : 12,
          paddingTop: 10,
          paddingBottom: count > 1 ? 4 : 10,
          opacity: pressed ? 0.7 : 1,
        })}
      >
        {url && (
          <Image
            source={{ uri: url }}
            resizeMode="contain"
            style={{ width: '100%', height: 54, marginBottom: 6 }}
          />
        )}
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: compact ? 7 : 10, minHeight: 54 }}>
          {branded && (
            <Image
              source={require('../../../assets/hero/skillverse.png')}
              accessible={false}
              style={{ width: compact ? 30 : 36, height: compact ? 30 : 36, borderRadius: 10 }}
            />
          )}
          <View style={{ flex: 1, gap: 3 }}>
            {branded && <Text style={[ui.title, { fontSize: 14, lineHeight: 18 }]}>SkillVerse AI</Text>}
            <Animated.View style={{ opacity }}>
              <Text
                style={{
                  color: branded ? C.slateDark : C.navy,
                  fontSize: 12,
                  fontWeight: branded ? '500' : '700',
                  lineHeight: 16,
                }}
              >
                {headline}
              </Text>
              {(!defaultCopy || !intro) && (
                <Text style={{ color: '#08776C', fontSize: 11, lineHeight: 15 }}>{subtitle}</Text>
              )}
            </Animated.View>
          </View>
          <View style={{ alignItems: 'center', maxWidth: '32%', gap: 4 }}>
            <View
              style={{
                backgroundColor: C.blue,
                paddingHorizontal: compact ? 8 : 11,
                minHeight: 32,
                paddingVertical: 6,
                borderRadius: 10,
                flexDirection: 'row',
                alignItems: 'center',
                gap: 4,
              }}
            >
              <Text style={{ color: 'white', fontWeight: '700', fontSize: 12, flexShrink: 1 }}>
                {standard ? 'Explore' : b.cta}
              </Text>
              <ExternalLink color="white" size={12} />
            </View>
            {standard && (
              <Text style={{ fontSize: 10, fontWeight: '600', color: '#08776C', textAlign: 'center' }}>
                Free to start
              </Text>
            )}
          </View>
        </View>
      </Pressable>
      {count > 1 && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={paused ? 'Play promotions' : 'Pause promotions'}
          onPress={() => pause((v) => !v)}
          hitSlop={{ top: 3, bottom: 4, left: 8, right: 8 }}
          style={{
            alignSelf: 'center',
            flexDirection: 'row',
            alignItems: 'center',
            gap: 4,
            height: 20,
            paddingHorizontal: 12,
          }}
        >
          {count <= 6 ? (
            slides.map((_, i) => (
              <View
                key={i}
                style={{
                  height: 4,
                  width: i === index % count ? 12 : 4,
                  borderRadius: 3,
                  backgroundColor: i === index % count ? C.blue : '#B6C8E4',
                }}
              />
            ))
          ) : (
            <Text style={ui.muted}>
              {(index % count) + 1}/{count}
            </Text>
          )}
          {paused ? <Play color={C.slateDark} size={12} /> : <Pause color={C.slateDark} size={12} />}
        </Pressable>
      )}
      {failed && <Text style={{ color: '#B91C1C', padding: 8 }}>Unable to open browser.</Text>}
    </View>
  );
}
