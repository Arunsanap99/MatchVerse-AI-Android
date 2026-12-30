import {ConfigProvider,useEnabled} from '@/providers/ConfigProvider';
import {MessageCircle} from 'lucide-react-native';
import { useFonts } from 'expo-font';
import * as Notifications from 'expo-notifications';
import { Platform, Pressable, Text as RNText, View } from 'react-native';
import '../global.css';

import { Stack, router, usePathname, useRootNavigationState } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import React, { useEffect } from 'react';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';

import { COLORS } from '@/constants/mockData';
import { AuthProvider, useAuth } from '@/providers/AuthProvider';
import { CompanyBrandProvider } from '@/providers/CompanyBrandProvider';
import { FxRatesProvider } from '@/providers/FxRatesProvider';
import { OtaUpdateProvider } from '@/providers/OtaUpdateProvider';

if (Platform.OS !== 'web')
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldPlaySound: true,
      shouldSetBadge: false,
      shouldShowBanner: true,
      shouldShowList: true,
    }),
  });
SplashScreen.preventAutoHideAsync().catch(() => {});

const PUBLIC_ROUTES = new Set(['/', '/home', '/jobs','/search','/auth', '/register', '/forgot-password', '/legal', '/help', '/app-update']);

function AuthGate({ children }: { children: React.ReactNode }) {
  const { loading, isAuthenticated } = useAuth();
  const pathname = usePathname();
  const navigationKey = useRootNavigationState()?.key;
  useEffect(() => {
    if (Platform.OS === 'web' || loading) return;
    let active = true;
    const opened = new Set<string>();
    const open = (response: Notifications.NotificationResponse | null) => {
      if (!active || !response) return;
      const id = response.notification.request.identifier;
      if (opened.has(id)) return;
      opened.add(id);
      const d = response.notification.request.content.data ?? {};
      if (d.kind === 'app_update' || d.url === '/app-update') {
        router.push('/app-update' as import('expo-router').Href);
      } else if (!isAuthenticated) {
        return;
      } else if (d.kind === 'support' || response.notification.request.content.title === 'New support reply') {
        router.push('/help');
      } else if (d.kind === 'application') router.push('/applications');
      else if (d.kind === 'interview') router.push('/interview-schedule');
      else if (typeof d.jobId === 'string' && /^[a-f0-9-]{36}$/i.test(d.jobId))
        router.push(('/job/' + d.jobId) as import('expo-router').Href);
      else router.push('/notifications');
      void Notifications.clearLastNotificationResponseAsync().catch(() => {});
    };
    void Notifications.getLastNotificationResponseAsync()
      .then(open)
      .catch(() => {});
    const subscription = Notifications.addNotificationResponseReceivedListener(open);
    return () => {
      active = false;
      subscription.remove();
    };
  }, [isAuthenticated, loading]);

  useEffect(() => {
    if (navigationKey) {
      SplashScreen.hideAsync().catch(() => {});
    }
  }, [navigationKey]);

  useEffect(() => {
    if (loading || !navigationKey) return;
    const isPublic = pathname.startsWith('/job/') || pathname.startsWith('/company/') || PUBLIC_ROUTES.has(pathname);
    if (!isAuthenticated && !isPublic) {
      router.replace('/auth');
    }
  }, [isAuthenticated, loading, navigationKey, pathname]);

  const inset=useSafeAreaInsets();
  const assistant=useEnabled('matchy');
  return <>{children}{assistant&&isAuthenticated&&['/home','/matches','/jobs','/profile','/applications','/help','/interview-prep'].includes(pathname)&&<Pressable accessibilityLabel="Ask Matchy AI" accessibilityRole="button" onPress={()=>router.push('/matchy' as never)} style={{position:'absolute',bottom:inset.bottom+80,right:14,backgroundColor:'#08776C',width:46,height:46,borderRadius:23,alignItems:'center',justifyContent:'center',elevation:5}}><MessageCircle color="white" size={23}/></Pressable>}</>;
}

class NavigationErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { hasError: boolean }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false };
  }
  static getDerivedStateFromError() {
    return { hasError: true };
  }
  componentDidCatch() {
    // Prevent unhandled render exceptions from leaving Android on a blank screen.
  }
  render() {
    if (this.state.hasError) {
      return (
        <View style={{ flex: 1, backgroundColor: COLORS.white, alignItems: 'center', justifyContent: 'center', padding: 24, gap: 12 }}>
          <RNText style={{ fontSize: 18, fontWeight: '700', color: '#0F172A' }}>Something went wrong</RNText>
          <RNText style={{ fontSize: 14, color: '#475569', textAlign: 'center' }}>
            Tap below to reload Home safely.
          </RNText>
          <Pressable
            onPress={() => {
              this.setState({ hasError: false });
              router.replace('/home');
            }}
            style={{ backgroundColor: COLORS.blue, paddingHorizontal: 20, paddingVertical: 11, borderRadius: 10 }}
          >
            <RNText style={{ color: '#FFFFFF', fontWeight: '600', fontSize: 14 }}>Reload Home</RNText>
          </Pressable>
        </View>
      );
    }
    return this.props.children;
  }
}

export default function RootLayout() {
  const [loaded, error] = useFonts({
    MV400: require('../../assets/fonts/PlusJakartaSans_400Regular.ttf'),
    MV500: require('../../assets/fonts/PlusJakartaSans_500Medium.ttf'),
    MV600: require('../../assets/fonts/PlusJakartaSans_600SemiBold.ttf'),
    MV700: require('../../assets/fonts/PlusJakartaSans_700Bold.ttf'),
  });
  const [fontWaitExpired, setFontWaitExpired] = React.useState(false);
  useEffect(() => {
    if (loaded || error) return;
    const timer = setTimeout(() => setFontWaitExpired(true), 2000);
    return () => clearTimeout(timer);
  }, [loaded, error]);
  if (!loaded && !error && !fontWaitExpired) return null;
  return (
    <SafeAreaProvider>
      <AuthProvider>
        <OtaUpdateProvider>
          <FxRatesProvider>
            <CompanyBrandProvider>
              <ConfigProvider>
                <StatusBar style="dark" />
                <AuthGate>
                  <NavigationErrorBoundary>
                    <Stack
                      screenOptions={{
                        headerShown: false,
                        animation: 'none',
                        contentStyle: { backgroundColor: COLORS.white },
                      }}
                    />
                  </NavigationErrorBoundary>
                </AuthGate>
              </ConfigProvider>
            </CompanyBrandProvider>
          </FxRatesProvider>
        </OtaUpdateProvider>
      </AuthProvider>
    </SafeAreaProvider>
  );
}
