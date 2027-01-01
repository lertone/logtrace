import { Ionicons } from '@expo/vector-icons';
import { Tabs, usePathname, useRouter } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { ComponentProps } from 'react';
import { Text } from '../../components/Text';
import { useApp } from '../../lib/store';
import { useToast } from '../../components/ui';
import {
  getChatNavHidden,
  setChatNavHidden,
  subscribeChatNavHidden,
} from '../../lib/chat-chrome';

export default function TabsLayout() {
  const { palette, snapshot } = useApp();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const pathname = usePathname();
  const running = snapshot?.chatRuns ?? [];
  // 对话页双指外扩时隐藏底部导航栏，双指内缩恢复；离开对话页自动恢复。
  const [chatNavHidden, setChatNavHiddenState] = useState(getChatNavHidden());
  useEffect(() => subscribeChatNavHidden(setChatNavHiddenState), []);
  useEffect(() => {
    if (pathname !== '/chat' && getChatNavHidden()) {
      setChatNavHidden(false);
    }
  }, [pathname]);
  const hideTabBar = chatNavHidden && pathname === '/chat';
  const icon =
    (name: ComponentProps<typeof Ionicons>['name']) =>
    ({ color, size }: { color: any; size: number }) => (
      <Ionicons name={name} color={color} size={size} />
    );
  // 对话放在底部导航正中间：实心强调色圆底，比其他 Tab 更醒目。
  const chatIcon = () => (
    <View
      style={[
        styles.chatCircle,
        { backgroundColor: palette.accent, borderColor: palette.panelTint },
      ]}
    >
      <Ionicons name="chatbubbles" size={18} color={palette.accentText} />
      {running.length > 0 ? (
        <View style={[styles.chatRunDot, { backgroundColor: palette.ok, borderColor: palette.accent }]} />
      ) : null}
    </View>
  );

  return (
    <>
      <NoticeWatcher />
      {running.length > 0 && pathname !== '/chat' ? (
        <View
          pointerEvents="box-none"
          style={[styles.bannerWrap, { top: Math.max(2, insets.top - 20) }]}
        >
          <Pressable
            onPress={() => router.push('/chat')}
            style={[
              styles.chatBanner,
              { backgroundColor: palette.accent, borderColor: palette.accentLine },
            ]}
          >
            <ActivityIndicator
              size="small"
              color={palette.accentText}
              style={{ transform: [{ scale: 0.55 }], marginHorizontal: -3 }}
            />
            <Text numberOfLines={1} style={styles.bannerText}>
              {running.length > 1 ? `${running.length} 个回复中` : '回复中'}
            </Text>
          </Pressable>
        </View>
      ) : null}
      <Tabs
        screenOptions={{
          headerShown: false,
          tabBarActiveTintColor: palette.accent,
          tabBarInactiveTintColor: palette.faint,
          tabBarStyle: {
            backgroundColor: palette.panelTint,
            borderTopColor: palette.accentLine,
            borderTopWidth: 1,
            height: 62 + insets.bottom,
            paddingTop: 5,
            paddingBottom: insets.bottom + 3,
            ...(hideTabBar ? { display: 'none' as const } : null),
          },
          tabBarLabelStyle: { fontSize: 10, fontWeight: '600' },
          tabBarHideOnKeyboard: true,
        }}
      >
        <Tabs.Screen name="index" options={{ title: '概览', tabBarIcon: icon('grid-outline') }} />
        <Tabs.Screen name="projects" options={{ title: '项目', tabBarIcon: icon('folder-outline') }} />
        <Tabs.Screen
          name="chat"
          options={{
            title: '对话',
            tabBarIcon: chatIcon,
            tabBarLabel: ({ focused }) => (
              <Text
                style={{
                  color: focused ? palette.accent : palette.faint,
                  fontSize: 10,
                  fontWeight: '700',
                }}
              >
                对话
              </Text>
            ),
          }}
        />
        <Tabs.Screen name="todos" options={{ title: '待办', tabBarIcon: icon('checkbox-outline') }} />
        <Tabs.Screen name="me" options={{ title: '我的', tabBarIcon: icon('person-circle-outline') }} />
      </Tabs>
    </>
  );
}

/**
 * Mirrors new computer-side results as an in-app message, so the phone shows
 * "待办完成 / 执行失败" even when the user is on another tab.
 */
function NoticeWatcher() {
  const { snapshot } = useApp();
  const { show } = useToast();
  const seen = useRef<Set<string> | null>(null);
  const runningPrev = useRef<number | null>(null);

  // 对话回复结束时（无论是手机还是桌面发起）给一个完成提醒。
  useEffect(() => {
    if (!snapshot) return;
    const count = snapshot.chatRuns?.length ?? 0;
    if (runningPrev.current !== null && runningPrev.current > 0 && count === 0) {
      show('Agent 回复完成', 'ok');
    }
    runningPrev.current = count;
  }, [snapshot?.chatRuns?.length, show]);

  useEffect(() => {
    if (!snapshot) return;
    const events = snapshot.todos.filter(
      (todo) => todo.status === 'done' || todo.status === 'failed',
    );
    if (seen.current === null) {
      seen.current = new Set(events.map((event) => `${event.id}:${event.status}`));
      return;
    }
    const fresh = events.filter((event) => !seen.current!.has(`${event.id}:${event.status}`));
    fresh.forEach((event) => seen.current!.add(`${event.id}:${event.status}`));
    const latest = fresh.sort((a, b) =>
      (b.updatedAt || '').localeCompare(a.updatedAt || ''),
    )[0];
    if (latest) {
      show(
        `${latest.status === 'done' ? '已完成' : '执行失败'} · ${latest.content}`.slice(0, 70),
        latest.status === 'done' ? 'ok' : 'error',
      );
    }
  }, [snapshot, show]);

  return null;
}

const styles = StyleSheet.create({
  bannerWrap: {
    position: 'absolute',
    left: 0,
    right: 0,
    zIndex: 20,
    alignItems: 'center',
  },
  chatBanner: {
    height: 20,
    maxWidth: '62%',
    borderRadius: 10,
    borderWidth: 1,
    paddingHorizontal: 9,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
  },
  bannerText: {
    fontSize: 9.5,
    fontWeight: '700',
  },
  chatCircle: {
    width: 32,
    height: 32,
    borderRadius: 16,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  chatRunDot: {
    position: 'absolute',
    top: -1,
    right: -1,
    width: 9,
    height: 9,
    borderRadius: 5,
    borderWidth: 1.5,
  },
});
