// "Single execution" service woken by the daily alarms and by the system
// sleep event. The system kills it after 600 ms and grants no timers: no BLE,
// no zml, no async code here. It collects, enqueues and exits; the send
// happens when the page is opened. At wake-up it also asks the system to open
// the page, which sends the queue and closes itself.
import { exit } from "@zos/app-service"
import { set as setAlarm } from "@zos/alarm"
import { Sleep } from "@zos/sensor"
import { collectHealthPayload } from "../shared/collect"
import {
  enqueueSync,
  getIntegrationEnabled,
  getLastWakeCaptureDate,
  getScheduleHours,
  setLastCapture,
  setAutoSyncRequest,
  setLastWakeCaptureDate,
} from "../shared/storage"

const PAGE = "page/index"
const TEST_PARAM = "test=open"

const SLEEP_EVENT = "os.health.sleep_status"

function pad(value) {
  return String(value).padStart(2, "0")
}

function localDate(now) {
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

function hourDistance(a, b) {
  const diff = Math.abs(a - b) % 24
  return Math.min(diff, 24 - diff)
}

// If the alarm parameter does not arrive, pick the nearest scheduled time.
function triggerFromClock(now) {
  const hours = getScheduleHours()
  const hour = now.getHours()
  return hourDistance(hour, hours.evening) < hourDistance(hour, hours.morning) ? "evening" : "morning"
}

function readTrigger(param, now) {
  const text = String(param || "")
  if (text.includes(SLEEP_EVENT)) return { trigger: "morning", wake: true }
  if (text.includes("trigger=evening")) return { trigger: "evening", wake: false }
  if (text.includes("trigger=morning")) return { trigger: "morning", wake: false }
  return { trigger: triggerFromClock(now), wake: false }
}

// The sleep event fires on every state change (also when falling asleep):
// keep only the first wake-up of the morning.
function shouldCaptureWake(now) {
  const hour = now.getHours()
  if (hour < 4 || hour >= 14) return false
  return getLastWakeCaptureDate() !== localDate(now)
}

// 1 asleep, 0 awake, null if the watch does not say.
function sleepingStatus() {
  try {
    const value = new Sleep().getSleepingStatus()
    return value === 0 || value === 1 ? value : null
  } catch {
    return null
  }
}

// Untested path: a one-shot alarm pointing at the page is the documented way
// to open a Mini Program from a background service. The outcome is recorded
// and shown in the phone settings.
function openPageToSend(now, source) {
  const request = { at: now.toISOString(), source, method: "none" }
  try {
    const id = setAlarm({ url: PAGE, delay: 3, param: "autosync" })
    if (id > 0) request.method = "alarm"
    else request.error = `alarm id ${id}`
  } catch (error) {
    request.error = String(error)
  }
  setAutoSyncRequest(request)
}

AppService({
  onInit(param) {
    try {
      if (!getIntegrationEnabled()) return
      const now = new Date()
      // Test from the phone settings: only try the automatic opening.
      if (String(param || "").includes(TEST_PARAM)) {
        openPageToSend(now, "test")
        return
      }
      const { trigger, wake } = readTrigger(param, now)
      if (wake) {
        if (!shouldCaptureWake(now)) return
        // A change towards sleep (back to sleep after a short wake): wait for
        // the real wake-up, so the screen does not light up at night.
        if (sleepingStatus() === 1) return
        setLastWakeCaptureDate(localDate(now))
      }
      enqueueSync(collectHealthPayload(trigger))
      setLastCapture({
        at: now.toISOString(),
        trigger,
        source: wake ? "wake" : "alarm",
        param: String(param || "").slice(0, 120),
      })
      if (wake) openPageToSend(now, "wake")
    } catch (error) {
      console.log("Zepp capture failed", String(error))
    } finally {
      exit()
    }
  },
})
