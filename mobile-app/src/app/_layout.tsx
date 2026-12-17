import { Stack, usePathname, useRouter } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useFonts } from 'expo-font';
import * as Notifications from 'expo-notifications';
import { useCallback, useEffect, useMemo } from 'react';
import { View } from 'react-native';
import { Gesture, GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler';
import { runOnJS } from 'react-native-reanimated';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { AppProvider, useApp } from '../lib/store';
import { openChatFiles } from '../lib/chat-files-signal';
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

function RootNavigator() {
  const { palette, mode } = useApp();
  const router = useRouter();
  const pathname = usePathname();
  // 手势回调在 UI 线程判定，只有真正触发时才回 JS 跳转，
  // 避免滚动时每一帧都占用 JS 线程导致滑动发涩。
  const handleSwipe = useCallback(
    (dx: number) => {
      if (pathname === '/chat') {
        // 正在某个会话里：右滑打开文件附件面板；在会话列表里：右滑返回。
        if (dx > 90 && !openChatFiles()) router.back();
        return;
      }
      if (dx < -80) router.push('/chat');
    },
    [pathname, router],
  );
  // 点通知栏里的「Agent 对话已结束」等提醒时，直接跳到对应对话界面。
  useEffect(() => {
    const openFromResponse = (response: Notifications.NotificationResponse | null) => {
      if (!response) return;
      const data = response.notification.request.content.data as
        | { url?: unknown }
        | undefined;
      const url = typeof data?.url === 'string' ? data.url : '';
      if (!url.startsWith('/chat?')) return;
      router.push(url as never);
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
  return (
    <View style={{ flex: 1 }}>
      <GestureDetector gesture={swipe}>
        <View style={{ flex: 1 }}>
          <StatusBar style={mode === 'dark' ? 'light' : 'dark'} />
          <Stack
        screenOptions={{
          headerStyle: { backgroundColor: palette.panelTint },
          headerTintColor: palette.text,
          headerTitleStyle: { fontSize: 16, fontWeight: '700' },
          headerShadowVisible: false,
          contentStyle: { backgroundColor: palette.bg },
          animation: 'slide_from_right',
        }}
      >
        <Stack.Screen name="index" options={{ headerShown: false }} />
        <Stack.Screen name="pair" options={{ headerShown: false }} />
        <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
        <Stack.Screen name="project/[id]" options={{ title: '项目详情' }} />
        <Stack.Screen name="personas" options={{ title: '人设与记忆' }} />
        <Stack.Screen name="skills" options={{ title: '技能' }} />
        <Stack.Screen name="ledger" options={{ title: '账本' }} />
        <Stack.Screen name="inbox" options={{ title: '通知' }} />
        <Stack.Screen name="chat" options={{ title: 'Agent 对话' }} />
        <Stack.Screen name="search" options={{ title: '搜索' }} />
        <Stack.Screen name="settings" options={{ title: '设置' }} />
        <Stack.Screen name="capture" options={{ title: '快速登记', presentation: 'modal' }} />
          </Stack>
        </View>
      </GestureDetector>
      {/* 右侧项目和对话抽屉挂在根布局，所有界面共用一个入口。 */}
      <ConversationsDrawer />
    </View>
  );
}
