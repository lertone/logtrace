package com.agentledger.logtrace

import android.app.Activity
import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Intent
import android.content.res.ColorStateList
import android.graphics.Color
import android.os.Bundle
import android.view.View
import android.view.WindowManager
import android.widget.ArrayAdapter
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.Spinner
import android.widget.TextView
import android.widget.Toast
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import com.agentledger.logtrace.widget.LogTraceWidget
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/**
 * 桌面小组件「+」的轻量弹窗：不进入 APP，直接把速记/待办写进文件，
 * 触发一次组件更新后由 JS 侧通过 companion 发送到电脑。
 */
class QuickCaptureActivity : Activity() {
  private var kind = "quick_note"
  private lateinit var tabNote: TextView
  private lateinit var tabTodo: TextView
  private lateinit var projectSpinner: Spinner
  private lateinit var input: EditText
  private var projects: List<Pair<String, String>> = emptyList()

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    window.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)
    WindowCompat.setDecorFitsSystemWindows(window, false)
    setContentView(R.layout.activity_quick_capture)
    // Android 15 强制 edge-to-edge 后 adjustResize 不再缩放窗口，
    // 这里按输入法高度给根布局补底部内边距，保存按钮不会被键盘盖住。
    val root = findViewById<View>(R.id.root)
    val pad = (18 * resources.displayMetrics.density).toInt()
    ViewCompat.setOnApplyWindowInsetsListener(root) { view, insets ->
      val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
      val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
      view.setPadding(pad, pad + bars.top, pad, pad + maxOf(bars.bottom, ime.bottom))
      insets
    }

    tabNote = findViewById(R.id.tabNote)
    tabTodo = findViewById(R.id.tabTodo)
    projectSpinner = findViewById(R.id.projectSpinner)
    input = findViewById(R.id.input)

    loadProjects()
    applyTabs()

    tabNote.setOnClickListener {
      kind = "quick_note"
      applyTabs()
    }
    tabTodo.setOnClickListener {
      kind = "todo"
      applyTabs()
    }
    findViewById<Button>(R.id.btnCancel).setOnClickListener { finish() }
    findViewById<Button>(R.id.btnSave).setOnClickListener { save() }
    input.requestFocus()
  }

  private fun loadProjects() {
    val file = File(filesDir, "quick-capture-projects.json")
    if (file.exists()) {
      runCatching {
        val array = JSONArray(file.readText())
        projects = (0 until array.length()).mapNotNull { index ->
          val item = array.getJSONObject(index)
          val id = item.optString("id")
          if (id.isEmpty()) null else id to item.optString("label", id)
        }
      }
    }
    val labels =
      if (projects.isEmpty()) listOf("请先在电脑端登记项目")
      else projects.map { it.second }
    projectSpinner.adapter = ArrayAdapter(
      this,
      android.R.layout.simple_spinner_dropdown_item,
      labels,
    )
  }

  private fun applyTabs() {
    val active = Color.parseColor("#5B8FF0")
    val idle = Color.parseColor("#26282B")
    val showNotes = kind != "todo"
    tabNote.backgroundTintList = ColorStateList.valueOf(if (showNotes) active else idle)
    tabTodo.backgroundTintList = ColorStateList.valueOf(if (showNotes) idle else active)
    tabNote.setTextColor(if (showNotes) Color.WHITE else Color.parseColor("#A8A8A8"))
    tabTodo.setTextColor(if (showNotes) Color.parseColor("#A8A8A8") else Color.WHITE)
    projectSpinner.visibility = if (showNotes) View.GONE else View.VISIBLE
  }

  private fun save() {
    val text = input.text.toString().trim()
    if (text.isEmpty()) {
      Toast.makeText(this, "先写点内容", Toast.LENGTH_SHORT).show()
      return
    }
    val isTodo = kind == "todo"
    val projectId =
      if (isTodo) projects.getOrNull(projectSpinner.selectedItemPosition)?.first ?: "" else ""
    if (isTodo && projectId.isEmpty()) {
      Toast.makeText(this, "待办需要先绑定项目，请到电脑登记后重试", Toast.LENGTH_LONG).show()
      return
    }
    runCatching {
      val payload = JSONObject()
        .put("kind", if (isTodo) "todo" else "quick_note")
        .put("content", text)
        .put("projectId", projectId)
        .put("createdAt", System.currentTimeMillis())
      File(filesDir, "quick-capture.json").writeText(payload.toString())
      triggerWidgetUpdate()
    }.onFailure {
      Toast.makeText(this, "保存失败：${it.message}", Toast.LENGTH_SHORT).show()
      return
    }
    Toast.makeText(this, "已保存，正在同步…", Toast.LENGTH_SHORT).show()
    finish()
  }

  /** 触发组件更新，让 JS headless 任务把草稿发送到电脑。 */
  private fun triggerWidgetUpdate() {
    val manager = AppWidgetManager.getInstance(this)
    val component = ComponentName(this, LogTraceWidget::class.java)
    val ids = manager.getAppWidgetIds(component)
    if (ids.isEmpty()) return
    val intent = Intent(this, LogTraceWidget::class.java).apply {
      action = AppWidgetManager.ACTION_APPWIDGET_UPDATE
      putExtra(AppWidgetManager.EXTRA_APPWIDGET_IDS, ids)
    }
    sendBroadcast(intent)
  }
}
