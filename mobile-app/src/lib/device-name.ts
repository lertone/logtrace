import Constants from 'expo-constants';
import { NativeModules, Platform } from 'react-native';

interface DeviceInfoNative {
  getDeviceName?: () => Promise<string>;
}

function fallbackName(): string {
  if (Platform.OS === 'android') {
    const constants = Platform.constants as unknown as {
      Manufacturer?: string;
      Brand?: string;
      Model?: string;
    };
    const maker = (constants.Manufacturer || constants.Brand || '').trim();
    const model = (constants.Model || '').trim();
    if (model) {
      return maker && !model.toLowerCase().startsWith(maker.toLowerCase())
        ? `${maker} ${model}`
        : model;
    }
  }
  const constantName = (Constants as unknown as { deviceName?: string }).deviceName;
  return constantName?.trim() || (Platform.OS === 'ios' ? 'iPhone' : '手机');
}

/**
 * 手机在系统设置里的真实设备名称（例如「Xiaomi 15 Pro」）。
 * 原生模块优先读取系统设置里的设备名，取不到再退回「厂商 + 型号」。
 */
export async function resolveDeviceName(): Promise<string> {
  try {
    const native = (NativeModules as unknown as { LogTraceOngoing?: DeviceInfoNative })
      .LogTraceOngoing;
    if (native?.getDeviceName) {
      const name = (await native.getDeviceName()).trim();
      if (name) return name.slice(0, 48);
    }
  } catch {
    // 原生模块不可用时退回系统常量。
  }
  return fallbackName().slice(0, 48);
}
