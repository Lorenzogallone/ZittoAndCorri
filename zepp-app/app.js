import { BaseApp } from "@zeppos/zml/base-app"
import { scheduleDailySyncs } from "./shared/schedule"
import { getIntegrationEnabled, noteAutoSyncOpening } from "./shared/storage"

App(
  BaseApp({
    globalData: {},
    onCreate(param) {
      try {
        if (String(param || "").includes("autosync")) noteAutoSyncOpening()
      } catch {}
      if (getIntegrationEnabled()) scheduleDailySyncs()
    },
    onDestroy() {},
  }),
)
