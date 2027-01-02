import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';
import type { Snapshot } from './types';

// APP 在前台时也把通知显示在通知栏，而不是静默吞掉。
// 前台是否播放声音由电脑端配置同步过来的开关控制（见 setSoundEnabled）。
let soundEnabled = true;

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: soundEnabled,
    shouldSetBadge: false,
  }),
});

/** 更新前台通知是否播放声音（由电脑端 config.notificationSound 同步）。 */
export function setSoundEnabled(enabled: boolean) {
  soundEnabled = enabled;
}

let permission: Promise<boolean> | null = null;

/** 请求一次通知权限并建好 Android 通知渠道；结果缓存在模块里。 */
export function ensureNotifications(): Promise<boolean> {
  if (!permission) {
    permission = (async () => {
      try {
        if (Platform.OS === 'android') {
          await Notifications.setNotificationChannelAsync('logtrace', {
            name: 'Log Trace 提醒',
            importance: Notifications.AndroidImportance.DEFAULT,
            vibrationPattern: [0, 250, 250, 250],
          });
        }
        const current = await Notifications.getPermissionsAsync();
        if (current.granted) return true;
        const asked = await Notifications.requestPermissionsAsync();
        return asked.granted;
      } catch {
        return false;
      }
    })();
  }
  return permission;
}

/** 立即弹一条系统通知；data 里带跳转地址，点通知可直接进入对应页面。失败不影响业务。 */
export async function pushNotification(
  title: string,
  body: string,
  data?: Record<string, unknown>,
  sound = true,
) {
  try {
    if (!(await ensureNotifications())) return;
    await Notifications.scheduleNotificationAsync({
      content: { title, body, sound: sound ? 'default' : false, data: data ?? {} },
      trigger: null,
    });
  } catch {
    // 通知只是提醒，不能影响同步。
  }
}

/**
 * 对比前后两份快照，把「电脑端发生的事」推到通知栏。
 * 只在已有上一份快照时比较，避免首次加载把历史事件全部弹一遍。
 */
export function detectSnapshotEvents(previous: Snapshot, next: Snapshot) {
  // 铃声开关由电脑端配置同步过来；没有该字段（旧版快照）时按开启处理。
  const sound = next.config?.notificationSound !== false;
  setSoundEnabled(sound);
  const hasEventQueue = Array.isArray(next.notifications);
  if (hasEventQueue) {
    // 电脑端生成的任务完成/失败事件队列：即使 App 在后台期间错过了
    // chatRuns 的出现和消失，回到前台/恢复同步后仍能按 id 补发一次通知。
    const knownIds = new Set((previous.notifications ?? []).map((item) => item.id));
    for (const item of next.notifications ?? []) {
      if (!item?.id || knownIds.has(item.id)) continue;
      knownIds.add(item.id);
      const data = item.url ? { url: item.url } : undefined;
      void pushNotification(item.title, item.body, data, sound);
    }
  } else {
    // 旧版电脑端快照没有 notifications 队列：保留原来的 diff 兜底。
    const beforeTodos = new Map(previous.todos.map((todo) => [todo.id, todo.status]));
    for (const todo of next.todos) {
      const before = beforeTodos.get(todo.id);
      if (before === todo.status) continue;
      if (todo.status === 'done' && before === 'doing') {
        void pushNotification('待办已完成', `${todo.project} · ${todo.content}`, { url: '/todos' }, sound);
      } else if (todo.status === 'failed' && before === 'doing') {
        void pushNotification('待办执行失败', `${todo.project} · ${todo.content}`, { url: '/todos' }, sound);
      }
    }
    const running = new Set((next.chatRuns ?? []).map((run) => run.runId));
    for (const run of previous.chatRuns ?? []) {
      if (!running.has(run.runId)) {
        const url = run.sessionId
          ? `/chat?sessionId=${encodeURIComponent(run.sessionId)}${
              run.agentId ? `&agentId=${encodeURIComponent(run.agentId)}` : ''
            }`
          : '';
        void pushNotification(
          'Agent 对话已结束',
          run.agentId ? `${run.agentId} 的会话已完成，点开查看结果` : '电脑端会话已完成',
          url ? { url } : undefined,
          sound,
        );
      }
    }
  }

  const knownProposals = new Set(previous.proposals.map((proposal) => proposal.id));
  const freshProposals = next.proposals.filter(
    (proposal) => proposal.status === 'pending' && !knownProposals.has(proposal.id),
  );
  if (freshProposals.length > 0) {
    void pushNotification(
      '有新的提交待审批',
      `${freshProposals.length} 个提交等待你在电脑端确认`,
      { url: '/inbox' },
      sound,
    );
  }
}
