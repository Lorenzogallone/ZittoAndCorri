import { BaseApp } from "@zeppos/zml/base-app"
import { scheduleDailySyncs } from "./shared/schedule"
import { getIntegrationEnabled, noteAutoSyncParam } from "./shared/storage"

App(
  BaseApp({
    globalData: {},
    onCreate(param) {
      try {
        if (String(param || "").includes("autosync")) noteAutoSyncParam()
      } catch {}
      if (getIntegrationEnabled()) scheduleDailySyncs()
    },
    onDestroy() {},
  }),
)
