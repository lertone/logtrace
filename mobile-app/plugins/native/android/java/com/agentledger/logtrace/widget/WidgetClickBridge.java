package com.agentledger.logtrace.widget;

import android.content.Context;
import android.content.Intent;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;

import com.facebook.react.ReactApplication;
import com.facebook.react.ReactHost;
import com.facebook.react.bridge.Arguments;
import com.facebook.react.bridge.ReactContext;
import com.facebook.react.jstasks.HeadlessJsTaskConfig;
import com.facebook.react.jstasks.HeadlessJsTaskContext;
import com.reactnativeandroidwidget.RNWidgetUtil;

import org.json.JSONObject;

import java.util.HashMap;
import java.util.Map;

/**
 * 组件点击的热路径：应用进程还活着时，直接在广播里启动 headless JS 任务。
 * 库默认把每次点击都排进 WorkManager，单次点击要等 1 秒以上，连点还会串行排队。
 */
public final class WidgetClickBridge {
  private static final String TASK_KEY = "RNWidgetBackgroundTask";
  private static final long TASK_TIMEOUT_MS = 30 * 1000;

  private WidgetClickBridge() {}

  /**
   * @return true 表示任务已经在当前进程启动，调用方不要再走 WorkManager。
   *         false 表示应用进程尚未启动 JS，需要回退到库的原有路径。
   */
  public static boolean start(Context context, String widgetName, Intent intent) {
    ReactHost host = ((ReactApplication) context.getApplicationContext()).getReactHost();
    if (host == null) return false;
    ReactContext reactContext = host.getCurrentReactContext();
    if (reactContext == null) return false;

    int widgetId = intent.getIntExtra("widgetId", -1);
    Map<String, Object> args = new HashMap<>();
    args.put("widgetName", widgetName);
    args.put("widgetId", widgetId);
    args.put("width", RNWidgetUtil.getWidgetWidth(context, widgetId));
    args.put("height", RNWidgetUtil.getWidgetHeight(context, widgetId));
    args.put("widgetAction", "WIDGET_CLICK");
    args.put("clickAction", intent.getStringExtra("clickAction"));
    args.put("clickActionData", clickDataJson(intent.getBundleExtra("clickActionData")));
    args.put("screenInfo", RNWidgetUtil.getScreenInfo(context).toHashMap());

    HeadlessJsTaskConfig config =
        new HeadlessJsTaskConfig(TASK_KEY, Arguments.makeNativeMap(args), TASK_TIMEOUT_MS, true);
    new Handler(Looper.getMainLooper())
        .post(() -> HeadlessJsTaskContext.getInstance(reactContext).startTask(config));
    return true;
  }

  private static String clickDataJson(Bundle bundle) {
    if (bundle == null) return "{}";
    try {
      return new JSONObject(Arguments.fromBundle(bundle).toHashMap()).toString();
    } catch (Exception error) {
      return "{}";
    }
  }
}
