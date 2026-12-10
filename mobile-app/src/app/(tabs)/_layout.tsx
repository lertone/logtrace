import { Ionicons } from '@expo/vector-icons';
import { Tabs } from 'expo-router';
import { useEffect, useRef } from 'react';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { ComponentProps } from 'react';
import { useApp } from '../../lib/store';
import { useToast } from '../../components/ui';

export default function TabsLayout() {
  const { palette, snapshot } = useApp();
  const insets = useSafeAreaInsets();
  const pending = snapshot?.stats.pendingProposals ?? 0;
  const icon =
    (name: ComponentProps<typeof Ionicons>['name']) =>
    ({ color, size }: { color: any; size: number }) => (
      <Ionicons name={name} color={color} size={size} />
    );

  return (
    <>
      <NoticeWatcher />
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: palette.accent,
        tabBarInactiveTintColor: palette.faint,
        tabBarStyle: {
          backgroundColor: palette.panelTint,
          borderTopColor: palette.accentLine,
          borderTopWidth: 1,
          height: 58 + insets.bottom,
          paddingTop: 6,
          paddingBottom: insets.bottom + 4,
        },
        tabBarLabelStyle: { fontSize: 10, fontWeight: '600' },
        tabBarHideOnKeyboard: true,
      }}
    >
      <Tabs.Screen name="index" options={{ title: '概览', tabBarIcon: icon('grid-outline') }} />
      <Tabs.Screen name="projects" options={{ title: '项目', tabBarIcon: icon('folder-outline') }} />
      <Tabs.Screen name="todos" options={{ title: '待办', tabBarIcon: icon('checkbox-outline') }} />
      <Tabs.Screen
        name="inbox"
        options={{
          title: '通知',
          tabBarIcon: icon('notifications-outline'),
          tabBarBadge: pending > 0 ? pending : undefined,
          tabBarBadgeStyle: { fontSize: 9, minWidth: 15, height: 15 },
        }}
      />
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
