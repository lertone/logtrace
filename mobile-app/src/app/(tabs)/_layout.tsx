import { Ionicons } from '@expo/vector-icons';
import { Tabs } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { ComponentProps } from 'react';
import { useApp } from '../../lib/store';

export default function TabsLayout() {
  const { palette } = useApp();
  const insets = useSafeAreaInsets();
  const icon =
    (name: ComponentProps<typeof Ionicons>['name']) =>
    ({ color, size }: { color: any; size: number }) => (
      <Ionicons name={name} color={color} size={size} />
    );

  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: palette.text,
        tabBarInactiveTintColor: palette.faint,
        tabBarStyle: {
          backgroundColor: palette.bgElev,
          borderTopColor: palette.border,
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
      <Tabs.Screen name="inbox" options={{ title: '审批', tabBarIcon: icon('shield-checkmark-outline') }} />
      <Tabs.Screen name="me" options={{ title: '我的', tabBarIcon: icon('person-circle-outline') }} />
    </Tabs>
  );
}
