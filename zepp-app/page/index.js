import { BasePage } from "@zeppos/zml/base-page"
import { createWidget, widget, prop, align } from "@zos/ui"
import { exit } from "@zos/router"
import { set as setAlarm } from "@zos/alarm"
import { setPageBrightTime } from "@zos/display"
import { px } from "@zos/utils"
import { APP_VERSION } from "../shared/version"
import { collectAndSync, flushPending } from "../shared/sync"
import { pullPlan } from "../shared/plan"
import {
  clearPendingSyncs,
  getAutoSyncRequest,
  getIntegrationEnabled,
  getLastResult,
  getPendingSyncs,
  getScheduleHours,
  markAutoSyncOpened,
  setAutoSyncRequest,
  setIntegrationEnabled,
  setScheduleHours,
  watchState,
} from "../shared/storage"
import { cancelDailySyncs, scheduleDailySyncs } from "../shared/schedule"

// An automatic opening (the daily alarm) closes itself this long after the send, or
// after AUTO_LIMIT_MS whatever happens. Any tap cancels the automatic exit.
const AUTO_CLOSE_DELAY_MS = 4000
const AUTO_LIMIT_MS = 45000
// Without the launch parameter, only a very recent request counts: a manual
// opening right after a failed automatic one must not close itself.
const AUTO_REQUEST_MAX_AGE_MS = 60 * 1000
const TEST_ALARM_DELAY_S = 15

const READINESS_LABELS = {
  intense: "spingi",
  ready: "pronto",
  moderate: "moderato",
  recovery: "recupero",
  rest: "riposo",
}

function pad(value) {
  return String(value).padStart(2, "0")
}

function sameDay(a, b) {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()
}

function timeLabel(iso) {
  const date = iso ? new Date(iso) : null
  if (!date || Number.isNaN(date.getTime())) return "mai"
  const clock = `${pad(date.getHours())}:${pad(date.getMinutes())}`
  const now = new Date()
  if (sameDay(date, now)) return `oggi ${clock}`
  const yesterday = new Date(now.getTime())
  yesterday.setDate(yesterday.getDate() - 1)
  if (sameDay(date, yesterday)) return `ieri ${clock}`
  return `${pad(date.getDate())}/${pad(date.getMonth() + 1)} ${clock}`
}

function nextCapture() {
  const hours = getScheduleHours()
  const now = new Date().getHours()
  const next = [hours.morning, hours.evening].sort((a, b) => a - b).find((hour) => hour > now)
  return `${pad(next ?? Math.min(hours.morning, hours.evening))}:00`
}

// Returns how the automatic opening was recognised, or null.
function autoOpeningSignal() {
  const request = getAutoSyncRequest()
  if (!request || request.method !== "alarm" || request.openedAt) return null
  if (request.paramSeenAt) return "param"
  const at = request.at ? new Date(request.at).getTime() : 0
  return at > 0 && Date.now() - at < AUTO_REQUEST_MAX_AGE_MS ? "recent" : null
}

Page(
  BasePage({
    state: { statusWidget: null, valuesWidget: null, syncing: false, auto: false, test: false, autoTimer: null },

    build() {
      const signal = autoOpeningSignal()
      this.state.auto = Boolean(signal)
      this.state.test = signal ? getAutoSyncRequest()?.source === "test" : false
      if (this.state.auto) {
        // Mark the request as used so a later manual opening is not closed.
        markAutoSyncOpened(signal)
        try { setPageBrightTime({ brightTime: AUTO_LIMIT_MS }) } catch {}
        this.state.autoTimer = setTimeout(() => this.closeIfAuto(), AUTO_LIMIT_MS)
      }
      createWidget(widget.TEXT, {
        x: px(53), y: px(54), w: px(360), h: px(52),
        text: "Zitto e Corri", text_size: px(34), color: 0xffffff,
        align_h: align.CENTER_H,
      })
      this.state.statusWidget = createWidget(widget.TEXT, {
        x: px(48), y: px(112), w: px(370), h: px(64),
        text: this.state.test ? "Apertura automatica riuscita" : this.state.auto ? "Invio dei dati della notte…" : "Pronto",
        text_size: px(22), color: 0xaeb8c4,
        align_h: align.CENTER_H, text_style: 1,
      })
      this.state.valuesWidget = createWidget(widget.TEXT, {
        x: px(48), y: px(184), w: px(370), h: px(128),
        text: this.summaryText(), text_size: px(23), color: 0xffffff,
        align_h: align.CENTER_H, text_style: 1,
      })
      createWidget(widget.BUTTON, {
        x: px(73), y: px(322), w: px(320), h: px(72), radius: px(32),
        text: "Sincronizza ora", text_size: px(26), color: 0xffffff,
        normal_color: 0x2563eb, press_color: 0x1d4ed8,
        click_func: () => {
          this.cancelAutoClose()
          this.syncNow("manual")
        },
      })
      createWidget(widget.TEXT, {
        x: px(133), y: px(404), w: px(200), h: px(30),
        text: `v${APP_VERSION}`, text_size: px(18), color: 0x6b7280,
        align_h: align.CENTER_H,
      })
      this.refreshConnection()
    },

    onDestroy() {
      if (this.state.autoTimer) clearTimeout(this.state.autoTimer)
    },

    summaryText() {
      const last = getLastResult()
      const lines = [`Ultimo invio: ${timeLabel(last?.at)}`, `In attesa: ${getPendingSyncs().length}`]
      const readiness = last?.readiness
      if (readiness && readiness.score != null) {
        const label = READINESS_LABELS[readiness.status]
        lines.push(`Prontezza ${Math.round(Number(readiness.score))}${label ? ` · ${label}` : ""}`)
      } else {
        lines.push(`Prossima raccolta: ${nextCapture()}`)
      }
      return lines.join("\n")
    },

    update(text) {
      this.state.statusWidget?.setProperty(prop.TEXT, text)
      this.state.valuesWidget?.setProperty(prop.TEXT, this.summaryText())
    },

    cancelAutoClose() {
      this.state.auto = false
      if (this.state.autoTimer) clearTimeout(this.state.autoTimer)
      this.state.autoTimer = null
    },

    closeIfAuto() {
      if (!this.state.auto) return
      try { exit() } catch {}
    },

    finishAuto() {
      if (!this.state.auto) return
      if (this.state.autoTimer) clearTimeout(this.state.autoTimer)
      this.state.autoTimer = setTimeout(() => this.closeIfAuto(), AUTO_CLOSE_DELAY_MS)
    },

    // Test from the phone settings: the page closes and an alarm reopens it in
    // TEST_ALARM_DELAY_S seconds, exactly like the daily one does every morning.
    testAutoOpen() {
      this.cancelAutoClose()
      const request = { at: new Date().toISOString(), source: "test", method: "none" }
      try {
        const id = setAlarm({ url: "page/index", delay: TEST_ALARM_DELAY_S, param: "autosync" })
        if (!(id > 0)) throw new Error(`alarm id ${id}`)
        request.method = "alarm"
        setAutoSyncRequest(request)
      } catch (error) {
        setAutoSyncRequest({ ...request, error: String(error) })
        this.update(`Prova non avviata:\n${String(error)}`)
        return
      }
      this.update("Prova: chiudo, si riapre tra circa 15 s")
      setTimeout(() => {
        try { exit() } catch {}
      }, 2000)
    },

    // Tells the phone the queue size and capture times, for its settings page.
    async reportState() {
      try {
        await this.request({ method: "REPORT_STATE", params: watchState() })
      } catch {}
    },

    async syncNow(trigger) {
      if (this.state.syncing) return
      if (!getIntegrationEnabled()) {
        // The button also completes a connection requested from the Zepp app:
        // the request to the phone starts the service.
        this.update("Controllo il collegamento…")
        const state = await this.refreshConnection()
        if (state && !getIntegrationEnabled() && !state.pairing) {
          this.update(state.pairingRequested ? "Codice scaduto o già usato: generane uno nuovo" : "Collega prima dall'app Zepp")
        }
        return
      }
      this.state.syncing = true
      this.update(trigger === "retry" ? "Invio dei dati in attesa…" : "Raccolta e invio…")
      try {
        const sent = await collectAndSync(this, trigger)
        this.update(sent > 0 ? "Dati inviati" : "Telefono o rete non disponibili")
      } catch {
        if (!getIntegrationEnabled()) {
          cancelDailySyncs()
          this.update("Collegamento revocato")
        } else {
          this.update("Non inviato: riproverò alla prossima apertura")
        }
      } finally {
        this.state.syncing = false
        await this.reportState()
      }
    },

    async flushQueue() {
      if (this.state.syncing || getPendingSyncs().length === 0) return
      this.state.syncing = true
      this.update(this.state.auto ? "Invio dei dati della notte…" : "Invio dei dati in attesa…")
      try {
        const sent = await flushPending(this)
        this.update(sent > 0 ? "Dati inviati" : "Telefono o rete non disponibili")
      } catch {
        this.update(getIntegrationEnabled() ? "Non inviato: riproverò alla prossima apertura" : "Collegamento revocato")
      } finally {
        this.state.syncing = false
      }
    },

    async refreshPlan() {
      try {
        await pullPlan(this)
      } catch (error) {
        console.log("Zepp plan pull failed", String(error))
      }
    },

    onCall(data) {
      if (data?.method === "SYNC_NOW") this.syncNow("manual")
      if (data?.method === "TEST_AUTO_OPEN") this.testAutoOpen()
      if (data?.method === "CONNECTION_STATE") {
        this.applyConnectionState(data.params?.enabled === true, data.params?.schedule)
      }
    },

    async refreshConnection() {
      let state = null
      try {
        state = await this.request({ method: "GET_CONNECTION_STATE", params: watchState() })
      } catch {
        this.update(getIntegrationEnabled() ? "Telefono non raggiungibile" : "Telefono non raggiungibile: apri l'app Zepp")
        this.finishAuto()
        return null
      }
      this.applyConnectionState(state?.enabled === true, state?.schedule)
      if (state?.pairing && !state.pairing.ok) {
        this.update(`Collegamento non riuscito:\n${state.pairing.error}`)
      }
      if (state?.enabled !== true) {
        this.finishAuto()
        return state
      }
      // The phone responds: send what the alarms queued and refresh the plan
      // for the "Today" widget.
      await this.flushQueue()
      await this.reportState()
      await this.refreshPlan()
      this.finishAuto()
      return state
    },

    applyConnectionState(enabled, schedule) {
      setIntegrationEnabled(enabled)
      if (enabled) {
        if (schedule && typeof schedule === "object") setScheduleHours(schedule)
        scheduleDailySyncs()
        if (!this.state.syncing) this.update("Collegato")
      } else {
        cancelDailySyncs()
        clearPendingSyncs()
        this.update("Non collegato")
      }
    },
  }),
)
