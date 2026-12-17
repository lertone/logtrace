import type { WidgetTaskHandlerProps } from 'react-native-android-widget';
import { LogTraceWidget } from './LogTraceWidget';
import {
  completeNoteFromWidget,
  flushQuickCapture,
  refreshWidgetData,
  runTodoFromWidget,
} from './actions';
import { readPending } from '../lib/pending';
import {
  readWidgetData,
  readWidgetTab,
  writeWidgetData,
  writeWidgetTab,
  type WidgetData,
  type WidgetTab,
} from './data';

/** 避免缩放/切页时每次事件都打一次网络，只在数据明显过期时刷新。 */
let lastFetchAt = 0;
const FRESH_MS = 20_000;

export async function widgetTaskHandler(props: WidgetTaskHandlerProps) {
  const { widgetInfo, widgetAction, clickAction, clickActionData, renderWidget } = props;
  let tab = await readWidgetTab();
  let data = await readWidgetData();
  // 切页只重绘本地缓存，不走网络，点击立即生效。
  let tabSwitch = false;
  let painted = false;

  const paint = (next: WidgetData | null) => {
    if (!next) return;
    painted = true;
    renderWidget(
      <LogTraceWidget
        data={next}
        width={widgetInfo.width}
        height={widgetInfo.height}
      />,
    );
  };

  if (widgetAction === 'WIDGET_CLICK' && clickAction) {
    if (clickAction === 'WIDGET_TAB') {
      const requested = clickActionData?.tab === 'todos' ? 'todos' : 'notes';
      tab = requested;
      tabSwitch = true;
      if (data) {
        data = { ...data, tab };
        paint(data);
      }
      await writeWidgetTab(tab);
      if (data) await writeWidgetData(data);
    } else if (clickAction === 'NOTE_DONE') {
      const noteId = String(clickActionData?.noteId || '');
      if (noteId && data) {
        // Remove it immediately so the tap feels instant; the server copy is
        // reconciled on the next sync.
        data = { ...data, notes: data.notes.filter((note) => note.id !== noteId) };
        await writeWidgetData(data);
        paint(data);
        const fresh = await syncAfter(completeNoteFromWidget(noteId), tab);
        if (fresh) data = fresh;
        else if (data) {
          // 离线：动作进了待同步队列，刷新角标数量，保持和 App 一致。
          data = { ...data, pending: (await readPending()).length };
          await writeWidgetData(data);
          paint(data);
        }
      }
    } else if (clickAction === 'RUN_TODO') {
      const todoId = String(clickActionData?.todoId || '');
      if (todoId) {
        const fresh = await syncAfter(runTodoFromWidget(todoId), tab);
        if (fresh) data = fresh;
      }
    }
  }

  // 先用缓存渲染一次：缩放和切页会立刻拿到正确布局，不用等网络返回。
  // 切页分支上画过一帧就不再重绘，少一次整图渲染。
  if (!tabSwitch) paint(data);

  // 原生「+」弹窗保存的草稿在更新/缩放时发出去，然后再补一次新数据。
  if (
    widgetAction === 'WIDGET_UPDATE' ||
    widgetAction === 'WIDGET_ADDED' ||
    widgetAction === 'WIDGET_RESIZED'
  ) {
    const flushed = await flushQuickCapture();
    if (flushed) {
      lastFetchAt = 0;
      if (flushed.status === 'queued' && data) {
        // 离线快速登记：先把新速记画到组件上，联网后 App 自动回放。
        if (flushed.kind === 'quick_note') {
          data = {
            ...data,
            pending: (await readPending()).length,
            notes: [
              { id: flushed.localId, text: flushed.content },
              ...data.notes.filter((note) => note.id !== flushed.localId),
            ],
          };
        } else {
          data = { ...data, pending: (await readPending()).length };
        }
        await writeWidgetData(data);
        paint(data);
      }
    }
  }

  const stale = !data || Date.now() - (data.updatedAt || 0) > FRESH_MS;
  if (!tabSwitch && stale && Date.now() - lastFetchAt > 5_000) {
    lastFetchAt = Date.now();
    const fresh = await refreshWidgetData(tab);
    if (fresh) data = fresh;
  }
  if (!data) data = await refreshWidgetData(tab);
  if (!tabSwitch || !painted) paint(data ?? null);
}

async function syncAfter(action: Promise<void>, tab: WidgetTab) {
  await action;
  return refreshWidgetData(tab);
}
