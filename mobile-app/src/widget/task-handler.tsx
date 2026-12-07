import type { WidgetTaskHandlerProps } from 'react-native-android-widget';
import { LogTraceWidget } from './LogTraceWidget';
import { readWidgetData } from './data';

export async function widgetTaskHandler(props: WidgetTaskHandlerProps) {
  const { widgetAction, renderWidget } = props;
  if (
    widgetAction !== 'WIDGET_ADDED' &&
    widgetAction !== 'WIDGET_UPDATE' &&
    widgetAction !== 'WIDGET_RESIZED'
  ) {
    return;
  }
  const data = await readWidgetData();
  renderWidget(<LogTraceWidget data={data} />);
}
