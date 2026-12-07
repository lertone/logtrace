import { FlexWidget, TextWidget } from 'react-native-android-widget';
import type { WidgetData } from './data';

function tokensLabel(value: number) {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1000) return `${(value / 1000).toFixed(1)}k`;
  return String(value);
}

function hoursLabel(minutes: number) {
  if (minutes >= 60) return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
  return `${minutes}m`;
}

/** Home-screen widget: one glance at the running todo, speed notes and usage. */
export function LogTraceWidget({ data }: { data: WidgetData | null }) {
  const view = data ?? {
    updatedAt: 0,
    project: 'Log Trace',
    openTodos: 0,
    doingTodo: '',
    note: '',
    tokens: 0,
    minutes: 0,
    projects: 0,
  };
  return (
    <FlexWidget
      clickAction="OPEN_APP"
      style={{
        height: 'match_parent',
        width: 'match_parent',
        backgroundColor: '#121212',
        borderRadius: 22,
        padding: 14,
        flexDirection: 'column',
        justifyContent: 'space-between',
      }}
    >
      <FlexWidget
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          width: 'match_parent',
        }}
      >
        <FlexWidget style={{ flexDirection: 'row', alignItems: 'center', flexGap: 6 }}>
          <TextWidget text="▮▮▮" style={{ fontSize: 10, color: '#63d29a' }} />
          <TextWidget
            text="Log Trace"
            style={{ fontSize: 12, fontWeight: '700', color: '#f2f2f2' }}
          />
        </FlexWidget>
        <TextWidget
          text={`${view.openTodos} 未完成`}
          style={{ fontSize: 10, color: view.openTodos ? '#f0b25a' : '#7a7a7a' }}
        />
      </FlexWidget>

      <FlexWidget style={{ flexDirection: 'column', flexGap: 4, marginTop: 8 }}>
        <TextWidget
          text={view.doingTodo || '还没有速记'}
          maxLines={2}
          truncate="END"
          style={{ fontSize: 13, fontWeight: '600', color: '#ededed' }}
        />
        <TextWidget
          text="全局速记 · 不关联项目"
          maxLines={1}
          truncate="END"
          style={{ fontSize: 10, color: '#8f8f8f' }}
        />
      </FlexWidget>

      <FlexWidget
        style={{
          flexDirection: 'row',
          justifyContent: 'space-between',
          marginTop: 8,
          width: 'match_parent',
        }}
      >
        <TextWidget
          text={`${tokensLabel(view.tokens)} tok`}
          style={{ fontSize: 10, color: '#9a8cff' }}
        />
        <TextWidget
          text={hoursLabel(view.minutes)}
          style={{ fontSize: 10, color: '#8f8f8f' }}
        />
        <TextWidget
          text={`${view.projects} 项目`}
          style={{ fontSize: 10, color: '#8f8f8f' }}
        />
      </FlexWidget>
    </FlexWidget>
  );
}
