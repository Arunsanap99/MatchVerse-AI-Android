import { CodeArt } from './CodeArt';
import { BrandLogo } from './BrandLogo';
import { LaunchArt } from './LaunchArt';
import { useCampaigns, track, visitCampaign, type Campaign } from './Promotion';
import { getSupabaseClient } from '@/lib/supabase';
import { useCallback, useRef, useState } from 'react';
import { Alert, AppState, Image, Pressable, ScrollView, View, useWindowDimensions } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { ArrowRight, Pause, Play } from 'lucide-react-native';
import { Text } from './Typography';
import { ui } from './Guide';
const originals = [
  {
    label: 'DISCOVER',
    title: 'Find your next role',
    body: 'Browse jobs without a resume.',
    link: '/jobs',
    color: '#132E58',
    art: require('../../../assets/hero/jobs.png'),
  },
  {
    label: 'YOUR RESUME',
    title: 'See where you fit',
    body: 'Compare skills and find gaps.',
    link: '/upload-resume',
    color: '#105D5B',
    art: require('../../../assets/hero/resume.png'),
  },
  {
    label: 'INTERVIEW PREP',
    title: 'Practice with purpose',
    body: 'Try role-specific questions.',
    link: '/interview-prep',
    color: '#2146AD',
    art: require('../../../assets/hero/interview.png'),
  },
  {
    label: 'FRESHERS',
    title: 'Start your career',
    body: 'Explore entry-level openings.',
    link: '/jobs?category=Freshers',
    color: '#443783',
    art: require('../../../assets/hero/graduate.png'),
  },
  {
    label: 'REMOTE',
    title: 'Work from anywhere',
    body: 'Find remote opportunities.',
    link: '/jobs?category=Remote',
    color: '#075573',
    art: require('../../../assets/hero/remote.png'),
  },
  {
    label: 'APPLICATIONS',
    title: 'Track your progress',
    body: 'Review status and next steps.',
    link: '/applications',
    color: '#163F74',
    art: require('../../../assets/hero/tracker.png'),
  },
];
function useHeroView(
  campaignId: string | undefined,
  height: number,
  viewport: React.RefObject<React.ComponentRef<typeof View> | null>,
  dragging: React.RefObject<boolean>,
) {
  useFocusEffect(
    useCallback(() => {
      if (!campaignId) return;
      let active = true;
      const timer = setTimeout(() => {
        if (dragging.current || AppState.currentState === 'background') return;
        viewport.current?.measureInWindow((x, y, w, h) => {
          if (active && h > 0 && w > 0 && Math.min(height, y + h) - Math.max(0, y) >= h / 2)
            void track({ id: campaignId }, 'home', false);
        });
      }, 1100);
      return () => {
        active = false;
        clearTimeout(timer);
      };
    }, [campaignId, height, viewport, dragging]),
  );
}
export function Hero({ signedIn }: { signedIn: boolean }) {
  const { width: screen, height } = useWindowDimensions();
  const width = Math.max(240, screen - 36);
  const campaigns = useCampaigns('home');
  // Two dedicated slots keep campaigns spaced between the six app features.
  type Slide = Omit<(typeof originals)[number], 'art'> & {
    art: number | null;
    campaign?: Campaign;
    coding?: boolean;
  };
  const featured: Slide[] = campaigns.slice(0, 2).map((c) => ({
    campaign: c,
    label: c.id,
    title: c.title,
    body: c.body,
    link: c.destination,
    color: '#103D79',
    art: null,
  }));
  const first = featured[0];
  if (featured.length === 1 && first.campaign?.creative === 'skillverse') {
    featured.push({
      ...first,
      label: first.label + '-practice',
      coding: true,
      title: 'Practice coding',
      body: 'DSA practice and AI mock interviews.',
      color: '#075563',
    });
  }
  const slides: Slide[] = [
    ...originals.slice(0, 2),
    ...featured.slice(0, 1),
    ...originals.slice(2, 5),
    ...featured.slice(1, 2),
    originals[5],
  ];
  const count = slides.length;
  const viewport = useRef<React.ComponentRef<typeof View>>(null);
  const scroll = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const position = useRef(0),
    dragging = useRef(false),
    lastTouch = useRef(0);
  const [index, pick] = useState(0),
    [paused, pause] = useState(false);
  const campaign = slides[index]?.campaign;
  const campaignId = campaign?.id;
  const delay = campaign ? campaign.duration * 1000 : 2000;
  useHeroView(campaignId, height, viewport, dragging);
  const move = useCallback(
    (i: number, animated = true) => {
      const target = i % count;
      position.current = target;
      pick(target);
      scroll.current?.scrollTo({ x: i * width, animated });
    },
    [width, count],
  );
  useFocusEffect(
    useCallback(() => {
      const init = setTimeout(() => move(position.current % count, false), 0);
      return () => clearTimeout(init);
    }, [move, count]),
  );
  useFocusEffect(
    useCallback(() => {
      let reset: ReturnType<typeof setTimeout> | undefined;
      const interval = setInterval(() => {
        if (
          paused ||
          dragging.current ||
          Date.now() - lastTouch.current < 1900 ||
          (AppState.currentState != null && !['active', 'unknown'].includes(AppState.currentState))
        )
          return;
        const next = position.current + 1;
        move(next);
        if (next === count)
          reset = setTimeout(() => {
            if (!dragging.current && position.current === 0) move(0, false);
          }, 750);
      }, delay);
      return () => {
        clearTimeout(reset);
        clearInterval(interval);
        dragging.current = false;
      };
    }, [move, paused, delay, count]),
  );
  const size = Math.min(92, Math.round(width * 0.235));
  return (
    <View style={{ gap: 4 }}>
      <View ref={viewport} collapsable={false} style={{ borderRadius: 22, overflow: 'hidden' }}>
        <ScrollView
          ref={scroll}
          horizontal
          pagingEnabled
          showsHorizontalScrollIndicator={false}
          bounces={false}
          onScrollBeginDrag={() => {
            dragging.current = true;
          }}
          onScrollEndDrag={() => {
            dragging.current = false;
            lastTouch.current = Date.now();
          }}
          onMomentumScrollEnd={(e) => {
            const next = Math.round(e.nativeEvent.contentOffset.x / width);
            if (next >= count) move(0, false);
            else {
              position.current = next;
              pick(next);
            }
          }}
        >
          {[...slides, slides[0]].map((b, i) => {
            const c = b.campaign;
            const skill = c?.creative === 'skillverse';
            const standard =
              skill &&
              b.title === 'Your Career Starts with the Right Skills.' &&
              b.body === 'Learn, Practice, Prepare and Get Hired with SkillVerse AI.';
            const art =
              !b.coding && c?.image_path
                ? {
                    uri: getSupabaseClient().storage.from('campaign-media').getPublicUrl(c.image_path).data
                      .publicUrl,
                  }
                : b.art;
            return (
              <Pressable
                key={b.label + i}
                accessibilityRole={c ? 'link' : 'button'}
                accessibilityLabel={c ? [b.title, b.body, c.cta].join('. ') : b.title}
                onPress={() =>
                  c
                    ? void visitCampaign(c, 'home').catch(() =>
                        Alert.alert('Unable to open promotion', 'Check your connection or refresh Home.'),
                      )
                    : router.push((!signedIn && !b.link.startsWith('/jobs') ? '/auth' : b.link) as never)
                }
                style={{
                  width,
                  borderRadius: 22,
                  backgroundColor: b.color,
                  flexDirection: 'row',
                  alignItems: 'center',
                  paddingLeft: 18,
                  paddingRight: 14,
                  minHeight: 142,
                  paddingVertical: 13,
                  overflow: 'hidden',
                }}
              >
                {skill && (
                  <>
                    <View
                      pointerEvents="none"
                      style={{
                        position: 'absolute',
                        right: -62,
                        top: -38,
                        width: 198,
                        height: 198,
                        borderRadius: 99,
                        backgroundColor: b.coding ? '#0B6975' : '#125996',
                      }}
                    />
                    <View
                      pointerEvents="none"
                      style={{
                        position: 'absolute',
                        right: -32,
                        bottom: -62,
                        width: 140,
                        height: 140,
                        borderRadius: 70,
                        backgroundColor: b.coding ? '#127E8A' : '#097D89',
                      }}
                    />
                  </>
                )}
                <View style={{ flex: 1, gap: 5, paddingRight: 5 }}>
                  {skill ? (
                    <View style={[ui.row, { gap: 6 }]}>
                      <Image
                        source={require('../../../assets/hero/skillverse.png')}
                        style={{ width: 18, height: 18, borderRadius: 5 }}
                      />
                      <Text style={{ fontSize: 12, color: 'white', fontWeight: '700' }}>SkillVerse AI</Text>
                    </View>
                  ) : b.label === 'DISCOVER' ? (
                    <View style={[ui.row, { gap: 6 }]}>
                      <View style={{ backgroundColor: 'white', borderRadius: 6, padding: 3 }}>
                        <BrandLogo size={16} />
                      </View>
                      <Text style={{ fontSize: 12, fontWeight: '700', color: 'white' }}>MatchVerse</Text>
                    </View>
                  ) : (
                    <>
                      <Text style={{ color: '#A8FFF2', fontWeight: '800', fontSize: 10, letterSpacing: 1.4 }}>
                        {c ? 'FEATURED' : b.label}
                      </Text>
                    </>
                  )}
                  <Text
                    numberOfLines={2}
                    style={[
                      ui.heading,
                      { color: 'white', fontSize: skill ? (width < 305 ? 15 : 17) : width < 340 ? 18 : 21 },
                    ]}
                  >
                    {standard ? 'Your career starts\nwith the right skills.' : b.title}
                  </Text>
                  <Text
                    numberOfLines={2}
                    style={[ui.muted, { color: '#EDF6FF', fontSize: 12, lineHeight: 17 }]}
                  >
                    {standard
                      ? width < 305
                        ? 'Learn. Practice. Get hired.'
                        : 'Learn, practice and get hired.'
                      : b.body}
                  </Text>
                  <View
                    style={[
                      ui.row,
                      { gap: 5 },
                      skill && {
                        backgroundColor: '#A0F8E6',
                        alignSelf: 'flex-start',
                        paddingHorizontal: 10,
                        paddingVertical: 5,
                        borderRadius: 14,
                      },
                    ]}
                  >
                    <Text
                      numberOfLines={1}
                      style={{
                        flexShrink: 1,
                        fontWeight: '700',
                        fontSize: 12,
                        color: skill ? '#0B3655' : 'white',
                      }}
                    >
                      {skill && c?.cta === 'Explore SkillVerse AI \u2014 Free to Get Started'
                        ? 'Explore for free'
                        : c?.cta || 'Explore'}
                    </Text>
                    <ArrowRight size={14} color={skill ? '#0B3655' : 'white'} />
                  </View>
                </View>
                {!art ? (
                  <View style={{ zIndex: 1, alignItems: 'center', justifyContent: 'center' }}>
                    {b.coding ? (
                      <CodeArt size={Math.min(102, Math.round(width * 0.29))} />
                    ) : (
                      <LaunchArt size={Math.min(102, Math.round(width * 0.29))} />
                    )}
                  </View>
                ) : (
                  <Image
                    source={art}
                    resizeMode="contain"
                    accessible={false}
                    style={{ alignSelf: 'flex-start', width: size, height: size }}
                  />
                )}
              </Pressable>
            );
          })}
        </ScrollView>
      </View>
      <View style={[ui.row, { justifyContent: 'center', gap: 0 }]}>
        {slides.map((b, i) => (
          <Pressable
            key={b.label}
            accessibilityRole="button"
            accessibilityLabel={'Slide ' + (i + 1)}
            accessibilityState={{ selected: index === i }}
            onPress={() => {
              lastTouch.current = Date.now();
              move(i);
            }}
            style={{
              width: Math.min(25, (width - 66) / count),
              height: 28,
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <View
              style={{
                height: 6,
                width: i === index ? 20 : 7,
                borderRadius: 6,
                backgroundColor: i === index ? '#2563EB' : '#CBD5E1',
              }}
            />
          </Pressable>
        ))}
        <Pressable
          accessibilityLabel={paused ? 'Play slides' : 'Pause slides'}
          hitSlop={6}
          style={{ position: 'absolute', right: 2, padding: 4 }}
          onPress={() => pause((x) => !x)}
        >
          {paused ? <Play size={15} color="#475569" /> : <Pause size={15} color="#475569" />}
        </Pressable>
      </View>
    </View>
  );
}
