import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { AppProvider, useApp } from '../lib/store';
import { DetailProvider, ToastProvider } from '../components/ui';
import { QuickCaptureFab } from '../components/QuickCapture';

export default function RootLayout() {
  return (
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
  );
}

function RootNavigator() {
  const { palette } = useApp();
  return (
    <>
      <StatusBar style={palette.bg === '#0d0d0d' ? 'light' : 'dark'} />
      <Stack
        screenOptions={{
          headerStyle: { backgroundColor: palette.bg },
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
        <Stack.Screen name="settings" options={{ title: '设置' }} />
        <Stack.Screen name="capture" options={{ title: '快速登记', presentation: 'modal' }} />
      </Stack>
    </>
  );
}
