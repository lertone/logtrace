import { Redirect } from 'expo-router';
import { Loading } from '../components/ui';
import { useApp } from '../lib/store';

export default function Index() {
  const { session, loading } = useApp();
  if (loading) return <Loading label="正在读取配对信息…" />;
  if (!session) return <Redirect href="/pair" />;
  return <Redirect href="/(tabs)" />;
}
