import AsyncStorage from '@react-native-async-storage/async-storage';
import type { WidgetTaskHandlerProps } from 'react-native-android-widget';
import { WIDGET_TAB_KEY } from '../lib/keys';
import { LogTraceWidget } from './LogTraceWidget';
import {
  completeNoteFromWidget,
  refreshWidgetData,
  runTodoFromWidget,
} from './actions';
import {
  readWidgetData,
  readWidgetTab,
  writeWidgetData,
  type WidgetData,
  type WidgetTab,
} from './data';

export async function widgetTaskHandler(props: WidgetTaskHandlerProps) {
  const { widgetAction, clickAction, clickActionData, renderWidget } = props;
  let tab = await readWidgetTab();
  let data = await readWidgetData();

  if (widgetAction === 'WIDGET_CLICK' && clickAction) {
    if (clickAction === 'WIDGET_TAB') {
      const requested = clickActionData?.tab === 'todos' ? 'todos' : 'notes';
      tab = requested;
      await AsyncStorage.setItem(WIDGET_TAB_KEY, tab);
      if (data) {
        data = { ...data, tab };
        await writeWidgetData(data);
      }
    } else if (clickAction === 'NOTE_DONE') {
      const noteId = String(clickActionData?.noteId || '');
      if (noteId && data) {
        // Remove it immediately so the tap feels instant; the server copy is
        // reconciled on the next sync.
        data = { ...data, notes: data.notes.filter((note) => note.id !== noteId) };
        await writeWidgetData(data);
        const fresh = await syncAfter(completeNoteFromWidget(noteId), tab);
        if (fresh) data = fresh;
      }
    } else if (clickAction === 'RUN_TODO') {
      const todoId = String(clickActionData?.todoId || '');
      if (todoId) {
        const fresh = await syncAfter(runTodoFromWidget(todoId), tab);
        if (fresh) data = fresh;
      }
    }
  }

  if (!data) data = await refreshWidgetData(tab);
  renderWidget(<LogTraceWidget data={data} />);
}

async function syncAfter(action: Promise<void>, tab: WidgetTab) {
  await action;
  return refreshWidgetData(tab);
}
