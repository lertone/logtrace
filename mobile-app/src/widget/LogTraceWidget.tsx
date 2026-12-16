import { FlexWidget, ListWidget, TextWidget } from 'react-native-android-widget';
import type { WidgetData } from './data';

const AGENT_COLORS = ['#5b8def', '#8a6cf2', '#e0873c', '#3fb27f', '#d15f7f', '#4aa3c7'] as const;

function BrandMark({ size }: { size: number }) {
  return (
    <FlexWidget
      style={{
        width: size,
        height: size,
        borderRadius: 6,
        backgroundColor: '#ededed',
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <FlexWidget
        style={{
          flexDirection: 'row',
          alignItems: 'flex-end',
          flexGap: 2,
          height: 11,
        }}
      >
        <FlexWidget style={{ width: 2.5, height: 5.5, borderRadius: 1.5, backgroundColor: '#111111' }} />
        <FlexWidget style={{ width: 2.5, height: 8, borderRadius: 1.5, backgroundColor: '#111111' }} />
        <FlexWidget style={{ width: 2.5, height: 10.5, borderRadius: 1.5, backgroundColor: '#111111' }} />
      </FlexWidget>
    </FlexWidget>
  );
}

function noteColor(id: string): `#${string}` {
  let hash = 0;
  for (let index = 0; index < id.length; index += 1) {
    hash = (hash * 31 + id.charCodeAt(index)) % 997;
  }
  return AGENT_COLORS[hash % AGENT_COLORS.length];
}

/**
 * 4×3 备忘录组件：只展示速记，点击条目打开 APP，左侧圆圈可标记完成。
 * 不再保留「速记 / 待办」分段切换，点开即可看到内容。
 */
export function LogTraceWidget({
  data,
  width,
  height,
}: {
  data: WidgetData | null;
  width?: number;
  height?: number;
}) {
  const view: WidgetData = data ?? {
    updatedAt: 0,
    tab: 'notes',
    notes: [],
    todos: [],
    pending: 0,
  };
  const compact = (width ?? 320) < 250;
  const padding = 11;
  const available = Math.max(60, (height ?? 220) - 84);
  const count = view.notes.length;
  // 组件高度由用户决定：先按舒适行高排，放不下再逐级压缩，尽量把速记都显示出来。
  let rowHeight = 38;
  let fontSize = 11.5;
  let maxLines = 2;
  if (count * rowHeight > available) {
    rowHeight = 30;
    fontSize = 10.5;
    maxLines = 1;
  }
  if (count * rowHeight > available) {
    rowHeight = 25;
    fontSize = 10;
    maxLines = 1;
  }
  // 列表高度要扣掉页脚，否则最后一条会被列表自己裁掉，和「还有 N 条」叠在一起。
  // 两遍计算：先按整块高度算能放几行，放不下就让出页脚再算一次。
  const fitRows = (space: number) => Math.max(1, Math.floor(space / rowHeight));
  let visibleRows = Math.max(2, fitRows(available));
  let overflow = Math.max(0, count - visibleRows);
  if (overflow > 0) {
    visibleRows = fitRows(available - 24);
    overflow = Math.max(0, count - visibleRows);
  }
  const listHeight = Math.max(60, available - (overflow > 0 ? 24 : 0));
  const notes = view.notes.slice(0, visibleRows);

  return (
    <FlexWidget
      style={{
        height: 'match_parent',
        width: 'match_parent',
        backgroundColor: '#0f0f0f',
        borderRadius: 20,
        padding,
        flexDirection: 'column',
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
          <BrandMark size={22} />
          <TextWidget
            text="Log Trace"
            style={{ fontSize: 11.5, fontWeight: '700', color: '#f0f0f0' }}
          />
          <TextWidget
            text={`速记 ${view.notes.length}`}
            style={{ fontSize: 9.5, color: '#8a8a8a' }}
          />
          {view.pending > 0 && !compact ? (
            <TextWidget text={`${view.pending} 待同步`} style={{ fontSize: 9, color: '#e0a33c' }} />
          ) : null}
        </FlexWidget>
        <FlexWidget
          clickAction="QUICK_CAPTURE"
          accessibilityLabel="新增速记"
          style={{
            width: 22,
            height: 22,
            borderRadius: 11,
            backgroundColor: '#ededed',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <TextWidget text="+" style={{ fontSize: 15, fontWeight: '700', color: '#111111' }} />
        </FlexWidget>
      </FlexWidget>

      <ListWidget
        style={{
          width: 'match_parent',
          height: listHeight,
          marginTop: 8,
        }}
      >
        {notes.length === 0 ? (
          <TextWidget
            text="点右上角 + 记一条速记"
            style={{ fontSize: 11, color: '#7d7d7d', padding: 3 }}
          />
        ) : (
          notes.map((note) => (
            <FlexWidget
              key={note.id}
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                width: 'match_parent',
                height: rowHeight,
                flexGap: 8,
              }}
            >
              <FlexWidget
                clickAction="NOTE_DONE"
                clickActionData={{ noteId: note.id }}
                accessibilityLabel="完成这条速记"
                style={{
                  width: 16,
                  height: 16,
                  borderRadius: 8,
                  borderWidth: 1.5,
                  borderColor: noteColor(note.id),
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              />
              <FlexWidget
                clickAction="OPEN_APP"
                style={{ width: 'match_parent', flexDirection: 'row', flexGap: 6 }}
              >
                <FlexWidget
                  style={{ width: 3, height: 14, borderRadius: 2, backgroundColor: noteColor(note.id) }}
                />
                <TextWidget
                  text={note.text}
                  maxLines={maxLines}
                  truncate="END"
                  style={{ fontSize, color: '#e8e8e8', lineHeight: rowHeight - 12 }}
                />
              </FlexWidget>
            </FlexWidget>
          ))
        )}
      </ListWidget>
      {overflow > 0 ? (
        <FlexWidget
          clickAction="OPEN_APP"
          accessibilityLabel="打开查看全部速记"
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'center',
            width: 'match_parent',
            height: 24,
          }}
        >
          <TextWidget
            text={`还有 ${overflow} 条 · 点开查看全部`}
            style={{ fontSize: 9.5, color: '#8a8a8a' }}
          />
        </FlexWidget>
      ) : null}
    </FlexWidget>
  );
}
