import { cancel, getAllAlarms, set, REPEAT_DAY } from "@zos/alarm"
import {
  getAlarmHour,
  getAlarmId,
  getScheduleHours,
  setAlarmHour,
  setAlarmId,
} from "./storage"

const SERVICE_PATH = "app-service/sync"
const PAGE_PATH = "page/index"
const TRIGGERS = ["morning", "evening"]
// The page opens by itself this many minutes after the morning capture, sends
// what is queued and closes (see page/index.js). Set here, from the app: a
// background service cannot open a page nor, as 1.0.12 showed, set alarms.
const SEND = "send"
export const SEND_MINUTE = 5

function nextLocalOccurrence(hour, minute = 0) {
  const now = new Date()
  const next = new Date(now.getTime())
  next.setHours(hour, minute, 0, 0)
  if (next.getTime() <= now.getTime()) next.setDate(next.getDate() + 1)
  return Math.floor(next.getTime() / 1000)
}

// List of this Mini App's alarms; null if the API does not respond.
function existingAlarms() {
  try {
    const ids = getAllAlarms()
    return Array.isArray(ids) ? ids : null
  } catch {
    return null
  }
}

function safeCancel(id) {
  if (!(id > 0)) return
  try { cancel(id) } catch {}
}

function ensureAlarm(trigger, hour, existing) {
  const previous = getAlarmId(trigger)
  // Alarm already present, persistent and at the right hour: leave it alone.
  if (previous > 0 && existing?.includes(previous) && getAlarmHour(trigger) === hour) return previous
  safeCancel(previous)
  const alarmId = set({
    url: SERVICE_PATH,
    time: nextLocalOccurrence(hour),
    repeat_type: REPEAT_DAY,
    store: true,
    param: `trigger=${trigger}`,
  })
  setAlarmId(trigger, alarmId > 0 ? alarmId : 0)
  setAlarmHour(trigger, alarmId > 0 ? hour : -1)
  return alarmId
}

// Daily alarm on the page itself, right after the morning capture.
function ensureSendAlarm(hour, existing) {
  const previous = getAlarmId(SEND)
  if (previous > 0 && existing?.includes(previous) && getAlarmHour(SEND) === hour) return previous
  safeCancel(previous)
  let alarmId = 0
  try {
    alarmId = set({
      url: PAGE_PATH,
      time: nextLocalOccurrence(hour, SEND_MINUTE),
      repeat_type: REPEAT_DAY,
      store: true,
      param: "autosync",
    })
  } catch {}
  setAlarmId(SEND, alarmId > 0 ? alarmId : 0)
  setAlarmHour(SEND, alarmId > 0 ? hour : -1)
  return alarmId
}

export function scheduleDailySyncs() {
  const hours = getScheduleHours()
  const existing = existingAlarms()
  const kept = TRIGGERS.map((trigger) => ensureAlarm(trigger, hours[trigger], existing))
  kept.push(ensureSendAlarm(hours.morning, existing))
  // The only alarms of this app are the daily ones: everything else
  // (old one-shot alarms, duplicates) gets cancelled.
  for (const id of existing || []) {
    if (!kept.includes(id)) safeCancel(id)
  }
}

export function cancelDailySyncs() {
  for (const trigger of [...TRIGGERS, SEND]) {
    safeCancel(getAlarmId(trigger))
    setAlarmId(trigger, 0)
    setAlarmHour(trigger, -1)
  }
  for (const id of existingAlarms() || []) safeCancel(id)
}
