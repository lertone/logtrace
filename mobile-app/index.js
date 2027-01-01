import { enableFreeze } from 'react-native-screens';
import { registerWidgetTaskHandler } from 'react-native-android-widget';
import { widgetTaskHandler } from './src/widget/task-handler';

// 后台的导航页面暂停重绘：切到别的 Tab 时不再跟着快照刷新整页，切回来更跟手。
enableFreeze(true);

registerWidgetTaskHandler(widgetTaskHandler);

import 'expo-router/entry';
