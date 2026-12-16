package com.agentledger.logtrace.widget;

import android.content.Context;
import android.content.Intent;

import com.agentledger.logtrace.QuickCaptureActivity;
import com.reactnativeandroidwidget.RNWidgetProvider;

public class LogTraceWidget extends RNWidgetProvider {
  @Override
  public void onReceive(Context context, Intent intent) {
    // 加号走原生直启：跳过 JS 任务与尺寸校正，点击后立即弹出快速新增。
    // 旧版本组件仍可能发 OPEN_URI，这里只拦截新的 QUICK_CAPTURE。
    if ((context.getPackageName() + ".WIDGET_CLICK").equals(intent.getAction())) {
      String clickAction = intent.getStringExtra("clickAction");
      if ("QUICK_CAPTURE".equals(clickAction)) {
        Intent capture = new Intent(context, QuickCaptureActivity.class);
        capture.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        context.startActivity(capture);
        return;
      }
      // 打开 App 必须在原生层直接启动：走 WidgetClickBridge 会把点击交给 JS 任务，
      // 而 JS 只处理完成速记/切页，OPEN_APP 落到空分支上，表现就是「点了没反应」。
      // 同时绕开库的尺寸校正：校正分支会吞掉一次点击再触发重绘。
      if ("OPEN_APP".equals(clickAction)) {
        Intent launch = context.getPackageManager()
            .getLaunchIntentForPackage(context.getPackageName());
        if (launch != null) {
          launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
          context.startActivity(launch);
        }
        return;
      }
      // 应用进程还活着时直接启动 JS 任务，不再排队等 WorkManager。
      if (clickAction != null
          && WidgetClickBridge.start(context, getClass().getSimpleName(), intent)) {
        return;
      }
    }
    super.onReceive(context, intent);
  }
}
