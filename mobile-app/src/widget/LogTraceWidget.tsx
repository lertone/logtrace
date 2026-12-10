import { FlexWidget, ListWidget, TextWidget } from 'react-native-android-widget';
import type { WidgetData } from './data';

const AGENT_COLORS = ['#5b8def', '#8a6cf2', '#e0873c', '#3fb27f', '#d15f7f', '#4aa3c7'] as const;

function agentInitial(name: string) {
  const clean = name.replace(/[-_].*$/, '').trim();
  return (clean[0] || '?').toUpperCase();
}

function agentColor(name: string): `#${string}` {
  let hash = 0;
  for (let index = 0; index < name.length; index += 1) {
    hash = (hash * 31 + name.charCodeAt(index)) % 997;
  }
  return AGENT_COLORS[hash % AGENT_COLORS.length];
}

function AgentBadge({ agent }: { agent: string }) {
  return (
    <FlexWidget
      style={{
        width: 18,
        height: 18,
        borderRadius: 9,
        backgroundColor: agentColor(agent || 'logtrace'),
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <TextWidget
        text={agentInitial(agent || 'LT')}
        style={{ fontSize: 9, fontWeight: '700', color: '#ffffff' }}
      />
    </FlexWidget>
  );
}

function Tab({
  label,
  active,
  tab,
}: {
  label: string;
  active: boolean;
  tab: 'notes' | 'todos';
}) {
  return (
    <FlexWidget
      clickAction="WIDGET_TAB"
      clickActionData={{ tab }}
      style={{
        paddingHorizontal: 10,
        paddingVertical: 4,
        borderRadius: 999,
        backgroundColor: active ? '#ededed' : '#1e1e1e',
        marginRight: 6,
      }}
    >
      <TextWidget
        text={label}
        style={{ fontSize: 10.5, fontWeight: '600', color: active ? '#111111' : '#a8a8a8' }}
      />
    </FlexWidget>
  );
}

/**
 * Home-screen widget: only quick notes and todos.
 *
 * - Header row holds the brand mark, tab switch and a "+" that opens the
 *   capture screen.
 * - The list scrolls inside the widget; every row is capped at two lines.
 * - Todo rows carry an execute button and the executor's agent badge.
 */
export function LogTraceWidget({ data }: { data: WidgetData | null }) {
  const view: WidgetData = data ?? {
    updatedAt: 0,
    tab: 'notes',
    notes: [],
    todos: [],
    pending: 0,
  };
  const showNotes = view.tab !== 'todos';

  return (
    <FlexWidget
      style={{
        height: 'match_parent',
        width: 'match_parent',
        backgroundColor: '#0f0f0f',
        borderRadius: 20,
        padding: 10,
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
          <FlexWidget
            style={{
              width: 22,
              height: 22,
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
              <FlexWidget
                style={{
                  width: 2.5,
                  height: 5.5,
                  borderRadius: 1.5,
                  backgroundColor: '#111111',
                }}
              />
              <FlexWidget
                style={{
                  width: 2.5,
                  height: 8,
                  borderRadius: 1.5,
                  backgroundColor: '#111111',
                }}
              />
              <FlexWidget
                style={{
                  width: 2.5,
                  height: 10.5,
                  borderRadius: 1.5,
                  backgroundColor: '#111111',
                }}
              />
            </FlexWidget>
          </FlexWidget>
          <TextWidget
            text="Log Trace"
            style={{ fontSize: 11.5, fontWeight: '700', color: '#f0f0f0' }}
          />
          {view.pending > 0 ? (
            <TextWidget
              text={`${view.pending} 待同步`}
              style={{ fontSize: 9, color: '#e0a33c' }}
            />
          ) : null}
        </FlexWidget>
        <FlexWidget
          clickAction="OPEN_URI"
          clickActionData={{ uri: 'logtrace://capture' }}
          accessibilityLabel="新增速记或待办"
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

      <FlexWidget
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          width: 'match_parent',
          marginTop: 8,
        }}
      >
        <Tab label={`速记 ${view.notes.length}`} active={showNotes} tab="notes" />
        <Tab label={`待办 ${view.todos.length}`} active={!showNotes} tab="todos" />
      </FlexWidget>

      <ListWidget
        style={{
          width: 'match_parent',
          height: 'match_parent',
          marginTop: 6,
        }}
      >
        {showNotes ? (
          view.notes.length === 0 ? (
            <TextWidget
              text="还没有速记，点右上角 + 记一条"
              style={{ fontSize: 11, color: '#7d7d7d', padding: 4 }}
            />
          ) : (
            view.notes.map((note) => (
              <FlexWidget
                key={note.id}
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  width: 'match_parent',
                  paddingVertical: 5,
                  flexGap: 7,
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
                    borderColor: '#5a5a5a',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                />
                <FlexWidget clickAction="OPEN_APP" style={{ width: 'match_parent' }}>
                  <TextWidget
                    text={note.text}
                    maxLines={2}
                    truncate="END"
                    style={{ fontSize: 11.5, color: '#e8e8e8', lineHeight: 15 }}
                  />
                </FlexWidget>
              </FlexWidget>
            ))
          )
        ) : view.todos.length === 0 ? (
          <TextWidget
            text="没有未完成的待办"
            style={{ fontSize: 11, color: '#7d7d7d', padding: 4 }}
          />
        ) : (
          view.todos.map((todo) => (
            <FlexWidget
              key={todo.id}
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                width: 'match_parent',
                paddingVertical: 5,
                flexGap: 6,
              }}
            >
              <FlexWidget
                style={{
                  width: 6,
                  height: 6,
                  borderRadius: 3,
                  backgroundColor: '#e0a33c',
                }}
              />
              <FlexWidget clickAction="OPEN_APP" style={{ width: 'match_parent' }}>
                <TextWidget
                  text={todo.text}
                  maxLines={2}
                  truncate="END"
                  style={{ fontSize: 11.5, color: '#e8e8e8', lineHeight: 15 }}
                />
                <TextWidget
                  text={todo.project}
                  maxLines={1}
                  truncate="END"
                  style={{ fontSize: 9, color: '#8a8a8a' }}
                />
              </FlexWidget>
              <AgentBadge agent={todo.agent} />
              <FlexWidget
                clickAction="RUN_TODO"
                clickActionData={{ todoId: todo.id }}
                accessibilityLabel="执行这条待办"
                style={{
                  width: 24,
                  height: 24,
                  borderRadius: 12,
                  backgroundColor: '#ededed',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <TextWidget text="▶" style={{ fontSize: 9, color: '#111111' }} />
              </FlexWidget>
            </FlexWidget>
          ))
        )}
      </ListWidget>
    </FlexWidget>
  );
}
