package com.agentledger.logtrace

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder

/**
 * 退到后台时的前台保活服务：不发网络请求，只让应用的 JS 长轮询继续拿到
 * 电脑端推送的任务完成事件，从而照常弹系统通知。回到前台立即停止。
 */
class BackgroundSyncService : Service() {
  private val channelId = "logtrace_background"
  private val notificationId = 42102

  override fun onCreate() {
    super.onCreate()
    ensureChannel()
    startForegroundCompat()
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    ensureChannel()
    startForegroundCompat()
    return START_STICKY
  }

  override fun onBind(intent: Intent?): IBinder? = null

  companion object {
    private const val PREFS = "logtrace_bg"
    private const val READY_KEY = "ready"

    fun setReady(context: Context, ready: Boolean) {
      try {
        context.applicationContext
          .getSharedPreferences(PREFS, Context.MODE_PRIVATE)
          .edit()
          .putBoolean(READY_KEY, ready)
          .apply()
      } catch (_: Throwable) {}
    }

    fun isReady(context: Context): Boolean {
      return try {
        context.applicationContext
          .getSharedPreferences(PREFS, Context.MODE_PRIVATE)
          .getBoolean(READY_KEY, false)
      } catch (_: Throwable) {
        false
      }
    }

    fun start(context: Context) {
      try {
        val intent = Intent(context, BackgroundSyncService::class.java)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
          context.applicationContext.startForegroundService(intent)
        } else {
          context.applicationContext.startService(intent)
        }
      } catch (_: Throwable) {}
    }

    fun stop(context: Context) {
      try {
        context.applicationContext.stopService(Intent(context, BackgroundSyncService::class.java))
      } catch (_: Throwable) {}
    }
  }

  private fun manager(): NotificationManager =
    getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

  private fun ensureChannel() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    if (manager().getNotificationChannel(channelId) != null) return
    val channel = NotificationChannel(
      channelId,
      "后台同步",
      NotificationManager.IMPORTANCE_LOW
    ).apply {
      description = "退到后台时保持连接，接收任务完成通知"
      setShowBadge(false)
      enableVibration(false)
      setSound(null, null)
      lockscreenVisibility = Notification.VISIBILITY_PUBLIC
    }
    manager().createNotificationChannel(channel)
  }

  private fun buildNotification(): Notification {
    val context = reactApplicationContext()
    val flags =
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
      } else {
        PendingIntent.FLAG_UPDATE_CURRENT
      }
    val intent = (context.packageManager.getLaunchIntentForPackage(context.packageName) ?: Intent()).apply {
      addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
    }
    val pending = PendingIntent.getActivity(context, notificationId, intent, flags)
    val builder =
