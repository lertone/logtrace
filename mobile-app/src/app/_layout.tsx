import { Stack, usePathname, useRouter } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useFonts } from 'expo-font';
import * as Notifications from 'expo-notifications';
import { useCallback, useEffect, useMemo, useRef } from 'react';
import { View } from 'react-native';
import { Gesture, GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler';
import { runOnJS } from 'react-native-reanimated';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { AppProvider, useMode, usePalette } from '../lib/store';
import { DetailProvider, ToastProvider } from '../components/ui';
import { QuickCaptureFab } from '../components/QuickCapture';
import { ConversationsDrawer } from '../components/ConversationsDrawer';

export default function RootLayout() {
  // Avenir 的开放替代：Poppins 随包内置，保证 Windows 与 Android 都有几何无衬线。
  const [fontsLoaded, fontError] = useFonts({
    Poppins: require('../../assets/fonts/Poppins-Regular.ttf'),
    'Poppins-SemiBold': require('../../assets/fonts/Poppins-SemiBold.ttf'),
  });
  if (!fontsLoaded && !fontError) return null;
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <AppProvider>
          <ToastProvider>
            <DetailProvider>
              <RootNavigator />
              <QuickCaptureFab />
            </DetailProvider>
          </ToastProvider>
        </AppProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

const HIDDEN_HEADER = { headerShown: false } as const;
const SCREEN_OPTIONS = {
  project: { title: '项目详情' },
  personas: { title: '人设与记忆' },
  skills: { title: '技能' },
  ledger: { title: '账本' },
  inbox: { title: '通知' },
  search: { title: '搜索' },
  settings: { title: '设置' },
  usage: { title: 'Token 与耗时' },
  capture: { title: '快速登记', presentation: 'modal' as const },
};

function RootNavigator() {
  const palette = usePalette();
  const mode = useMode();
  const router = useRouter();
  const pathname = usePathname();
  const pathnameRef = useRef(pathname);
  pathnameRef.current = pathname;
  // 对话页里横向滑动用于切换会话标签，根布局不再抢这段手势；
  // 其它页面左滑仍然直接进入 Agent 对话。
  const swipeEnabled = pathname !== '/chat';
  const handleSwipe = useCallback(
    (dx: number) => {
      if (pathnameRef.current === '/chat') return;
      if (dx < -80) router.push('/chat');
    },
    [router],
  );
  // 点通知栏里的「Agent 对话已结束」等提醒时，直接跳到对应对话界面。
  useEffect(() => {
    let lastHandled = '';
    const openUrl = (url: string) => {
      if (!url.startsWith('/')) return;
      if (url.startsWith('/chat')) {
        // 把 /chat?sessionId=..&agentId=.. 拆成路由参数，expo-router 在冷启动时更稳。
        const query = url.includes('?') ? url.slice(url.indexOf('?') + 1) : '';
        const params: Record<string, string> = {};
        for (const part of query.split('&')) {
          if (!part) continue;
          const [key, value = ''] = part.split('=');
          params[decodeURIComponent(key)] = decodeURIComponent(value);
        }
        params.t = String(Date.now());
        router.push({ pathname: '/chat', params } as never);
      } else {
        router.push(url as never);
      }
    };
    const openFromResponse = (response: Notifications.NotificationResponse | null) => {
      if (!response) return;
      const id = response.notification.request.identifier;
      if (id && id === lastHandled) return;
      lastHandled = id;
      const data = response.notification.request.content.data as
        | { url?: unknown }
        | undefined;
      const url = typeof data?.url === 'string' ? data.url : '';
      if (!url) return;
      // 冷启动时导航容器还没就绪，稍等一拍再跳。
      setTimeout(() => openUrl(url), 250);
    };
    const subscription = Notifications.addNotificationResponseReceivedListener(openFromResponse);
    // 冷启动时从通知点进来的那次响应，注册监听不会重新触发，需要主动取一次。
    Notifications.getLastNotificationResponseAsync()
      .then((response) => openFromResponse(response))
      .catch(() => {});
    return () => subscription.remove();
  }, [router]);

  const swipe = useMemo(
    () =>
      Gesture.Pan()
        .activeOffsetX([-36, 36])
        .failOffsetY([-28, 28])
        .onEnd((event) => {
          'worklet';
          runOnJS(handleSwipe)(event.translationX);
        }),
    [handleSwipe],
  );
  const screenOptions = useMemo(
    () => ({
      headerStyle: { backgroundColor: palette.panelTint },
      headerTintColor: palette.text,
      headerTitleStyle: { fontSize: 16, fontWeight: '700' as const },
      headerShadowVisible: false,
      contentStyle: { backgroundColor: palette.bg },
      animation: 'slide_from_right' as const,
    }),
    [palette.panelTint, palette.text, palette.bg],
  );
  // 导航树只在主题变化时重建：切 Tab / 切页面只更新 pathname，不重新渲染整个 Stack。
  const stack = useMemo(
    () => (
      <View style={{ flex: 1 }}>
        <StatusBar style={mode === 'dark' ? 'light' : 'dark'} />
        <Stack screenOptions={screenOptions}>
          <Stack.Screen name="index" options={HIDDEN_HEADER} />
          <Stack.Screen name="pair" options={HIDDEN_HEADER} />
          <Stack.Screen name="(tabs)" options={HIDDEN_HEADER} />
          <Stack.Screen name="project/[id]" options={SCREEN_OPTIONS.project} />
          <Stack.Screen name="personas" options={SCREEN_OPTIONS.personas} />
          <Stack.Screen name="skills" options={SCREEN_OPTIONS.skills} />
          <Stack.Screen name="ledger" options={SCREEN_OPTIONS.ledger} />
          <Stack.Screen name="inbox" options={SCREEN_OPTIONS.inbox} />
          <Stack.Screen name="search" options={SCREEN_OPTIONS.search} />
          <Stack.Screen name="settings" options={SCREEN_OPTIONS.settings} />
          <Stack.Screen name="usage" options={SCREEN_OPTIONS.usage} />
          <Stack.Screen name="capture" options={SCREEN_OPTIONS.capture} />
        </Stack>
      </View>
    ),
    [mode, screenOptions],
  );
  return (
    <View style={{ flex: 1 }}>
      {swipeEnabled ? <GestureDetector gesture={swipe}>{stack}</GestureDetector> : stack}
      {/* 右侧项目和对话抽屉挂在根布局，所有界面共用一个入口。 */}
      <ConversationsDrawer />
    </View>
  );
}
