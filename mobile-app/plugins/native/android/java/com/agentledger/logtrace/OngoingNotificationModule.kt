package com.agentledger.logtrace

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import java.net.URLEncoder

/**
 * 系统状态栏 / 刘海区的常驻「进行中」通知。
 *
 * Android 16 起支持 Live Updates：`setOngoing(true)` + `setShortCriticalText`
 * （以及 ProgressStyle）的通知会被系统提升到状态栏顶部，跟音乐播放器 / 热点共享
 * 显示在同一个胶囊区域。低版本则退化为普通常驻通知。
 */
class OngoingNotificationModule(context: ReactApplicationContext) :
  ReactContextBaseJavaModule(context) {

  private val channelId = "logtrace_ongoing"
  private val notificationId = 42101

  override fun getName(): String = NAME

  companion object {
    const val NAME = "LogTraceOngoing"
  }

  private fun manager(): NotificationManager =
    reactApplicationContext.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

  private fun ensureChannel() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    if (manager().getNotificationChannel(channelId) != null) return
    val channel = NotificationChannel(
      channelId,
      "Agent 回复进行中",
      NotificationManager.IMPORTANCE_LOW
    ).apply {
      description = "在状态栏显示正在回复的 Agent 会话"
      setShowBadge(false)
      enableVibration(false)
      setSound(null, null)
      lockscreenVisibility = Notification.VISIBILITY_PUBLIC
    }
    manager().createNotificationChannel(channel)
  }

  @ReactMethod
  fun update(count: Int, text: String?, sessionId: String?, agentId: String?) {
    try {
      val nm = manager()
      if (count <= 0) {
        nm.cancel(notificationId)
        return
      }
      ensureChannel()
      val context = reactApplicationContext
      val pendingFlags =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
          PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        } else {
          PendingIntent.FLAG_UPDATE_CURRENT
        }
      // 点通知直接跳到对应会话：带 sessionId/agentId 的 logtrace:// 深链交给 expo-router。
      val sid = sessionId?.trim().orEmpty()
      val aid = agentId?.trim().orEmpty()
      val intent =
        if (sid.isNotEmpty()) {
          val url =
            "logtrace://chat?sessionId=" +
              URLEncoder.encode(sid, "UTF-8") +
              "&agentId=" +
              URLEncoder.encode(aid, "UTF-8")
          Intent(Intent.ACTION_VIEW, Uri.parse(url), context, MainActivity::class.java).apply {
            addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
          }
        } else {
          (context.packageManager.getLaunchIntentForPackage(context.packageName) ?: Intent()).apply {
            addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
          }
        }
      val pending = PendingIntent.getActivity(context, notificationId, intent, pendingFlags)
      val title = if (count > 1) "$count 个 Agent 会话回复中" else "Agent 正在回复"
      val shortText = if (count > 1) "$count 个回复中" else "回复中"
      val body = text?.trim()?.takeIf { it.isNotEmpty() } ?: "点开查看实时进度"
      val builder =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
          Notification.Builder(context, channelId)
        } else {
          Notification.Builder(context)
        }
      builder
        .setSmallIcon(R.drawable.ic_stat_logtrace)
        .setContentTitle(title)
        .setContentText(body)
        .setOngoing(true)
        .setOnlyAlertOnce(true)
        .setAutoCancel(false)
        .setShowWhen(false)
        .setContentIntent(pending)
        .setCategory(Notification.CATEGORY_PROGRESS)
        .setVisibility(Notification.VISIBILITY_PUBLIC)
      if (Build.VERSION.SDK_INT >= 36) {
        try {
          builder.setShortCriticalText(shortText)
        } catch (_: Throwable) {
          // 某些 ROM 未实现该字段时忽略。
        }
        try {
          val style = Notification.ProgressStyle()
            .setProgressIndeterminate(true)
            .setStyledByProgress(true)
          builder.setStyle(style)
        } catch (_: Throwable) {
          // ProgressStyle 不可用时退回普通样式。
        }
      } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.JELLY_BEAN) {
        builder.setStyle(Notification.BigTextStyle().bigText(body))
      }
      nm.notify(notificationId, builder.build())
    } catch (_: Throwable) {
      // 通知失败不影响业务。
    }
  }

  /** 退到后台时启动/停止前台保活服务，确保任务完成通知仍能及时弹出。 */
  @ReactMethod
  fun setBackgroundSync(enabled: Boolean) {
    val context = reactApplicationContext.applicationContext
    if (enabled) BackgroundSyncService.start(context) else BackgroundSyncService.stop(context)
  }

  /** 标记当前是否已配对电脑；离开前台时由 Activity 在仍处于前台时拉起保活服务。 */
  @ReactMethod
  fun setBackgroundSyncReady(ready: Boolean) {
    BackgroundSyncService.setReady(reactApplicationContext.applicationContext, ready)
  }

  /** 手机在系统设置里显示的真实设备名称，供电脑端区分是哪台手机连接。 */
  @ReactMethod
  fun getDeviceName(promise: Promise) {
    val resolver = reactApplicationContext.contentResolver
    var custom: String? = null
    try {
      custom =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N_MR1) {
          Settings.Global.getString(resolver, Settings.Global.DEVICE_NAME)
        } else {
          Settings.Secure.getString(resolver, "bluetooth_name")
        }
    } catch (_: Throwable) {
      // 部分 ROM 读取设备名称会抛异常，继续用厂商 + 型号兜底。
    }
    val fallback =
      listOf(Build.MANUFACTURER, Build.MODEL)
        .filter { !it.isNullOrBlank() }
        .joinToString(" ")
        .trim()
        .ifEmpty { "手机" }
    promise.resolve(custom?.trim()?.takeIf { it.isNotEmpty() } ?: fallback)
  }

  // 供 React Native 事件发射器检查（当前不使用事件）。
  @ReactMethod
  fun addListener(eventName: String) {}

  @ReactMethod
  fun removeListeners(count: Int) {}
}
