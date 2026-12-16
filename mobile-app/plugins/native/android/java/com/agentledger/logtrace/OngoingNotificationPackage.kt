package com.agentledger.logtrace

import com.facebook.react.BaseReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.module.model.ReactModuleInfo
import com.facebook.react.module.model.ReactModuleInfoProvider

/** 注册系统状态栏 / 刘海常驻通知模块（兼容新架构混排）。 */
class OngoingNotificationPackage : BaseReactPackage() {
  override fun getModule(name: String, reactContext: ReactApplicationContext): NativeModule? =
    if (name == OngoingNotificationModule.NAME) OngoingNotificationModule(reactContext) else null

  override fun getReactModuleInfoProvider(): ReactModuleInfoProvider = ReactModuleInfoProvider {
    mapOf(
      OngoingNotificationModule.NAME to ReactModuleInfo(
        OngoingNotificationModule.NAME,
        OngoingNotificationModule::class.java.name,
        false,
        false,
        false,
        false,
      )
    )
  }
}
