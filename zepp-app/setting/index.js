import { APP_VERSION } from "../shared/version"

function action(storage, key) {
  storage.setItem(key, String(Date.now()))
}

const COLORS = {
  blue: "#2563EB",
  green: "#15803D",
  greenSoft: "#EAF8EF",
  amber: "#B54708",
  amberSoft: "#FFF6E5",
  red: "#B42318",
  redSoft: "#FFF0EE",
  ink: "#172033",
  muted: "#667085",
  border: "#E4E7EC",
  surface: "#FFFFFF",
  canvas: "#F5F7FB",
}

const BUTTON = { width: "100%", borderRadius: "12px" }
const HOUR = 60 * 60 * 1000
// Expected at least one send a day (wake-up); beyond this the status turns amber.
const STALE_AFTER = 30 * HOUR
const QUEUE_MAX = 14

// ---------- building blocks ----------

function card(children, style = {}) {
  return View({
    style: {
      background: COLORS.surface,
      border: `1px solid ${COLORS.border}`,
      borderRadius: "18px",
      padding: "16px 18px",
      marginBottom: "12px",
      ...style,
    },
  }, children)
}

function heading(text) {
  return Text({ bold: true, paragraph: true, style: { color: COLORS.ink, fontSize: "16px", margin: "0 0 10px" } }, text)
}

function body(text, style = {}) {
  return Text({
    paragraph: true,
    style: { color: COLORS.muted, fontSize: "13px", lineHeight: "1.5", margin: "0 0 10px", ...style },
  }, text)
}

// Two columns: a short bold label on the left, the explanation on the right.
function line(label, text, last = false) {
  return View({
    style: {
      display: "flex",
      alignItems: "flex-start",
      padding: "8px 0",
      borderBottom: last ? "none" : `1px solid ${COLORS.border}`,
    },
  }, [
    Text({ bold: true, style: { color: COLORS.ink, fontSize: "13px", width: "92px", flexShrink: "0" } }, label),
    Text({ style: { color: COLORS.muted, fontSize: "13px", lineHeight: "1.45", flex: "1" } }, text),
  ])
}

// "label ........ value" with the value in bold on the right.
function valueRow(label, value, last = false) {
  return View({
    style: {
      display: "flex",
      justifyContent: "space-between",
      padding: "8px 0",
      borderBottom: last ? "none" : `1px solid ${COLORS.border}`,
    },
  }, [
    Text({ style: { color: COLORS.muted, fontSize: "13px" } }, label),
    Text({ bold: true, style: { color: COLORS.ink, fontSize: "13px", textAlign: "right" } }, value),
  ])
}

function copyField(label, value, rows) {
  return TextInput({
    label,
    multiline: true,
    rows,
    value: value || "Nessun dato",
    onChange: () => {},
    labelStyle: { color: COLORS.ink, fontWeight: "600" },
    subStyle: { fontFamily: "monospace", fontSize: "11px", color: COLORS.muted },
  })
}

// ---------- formatting ----------

const MONTHS = ["gen", "feb", "mar", "apr", "mag", "giu", "lug", "ago", "set", "ott", "nov", "dic"]

function pad(value) {
  return String(value).padStart(2, "0")
}

function parseJson(text) {
  try { return JSON.parse(text || "null") } catch { return null }
}

function toDate(value) {
  const date = value ? new Date(value) : null
  return date && !Number.isNaN(date.getTime()) ? date : null
}

function startOfDay(date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
}

// "oggi alle 08:02", "ieri alle 23:00", "3 dic alle 08:00"
function when(value) {
  const date = toDate(value)
  if (!date) return "mai"
  const clock = `${pad(date.getHours())}:${pad(date.getMinutes())}`
  const days = Math.round((startOfDay(new Date()) - startOfDay(date)) / (24 * HOUR))
  if (days === 0) return `oggi alle ${clock}`
  if (days === 1) return `ieri alle ${clock}`
  return `${date.getDate()} ${MONTHS[date.getMonth()]} alle ${clock}`
}

// "adesso", "12 minuti fa", "3 ore fa", "2 giorni fa"
function ago(value) {
  const date = toDate(value)
  if (!date) return null
  const minutes = Math.max(0, Math.round((Date.now() - date.getTime()) / 60000))
  if (minutes < 2) return "adesso"
  if (minutes < 60) return `${minutes} minuti fa`
  const hours = Math.round(minutes / 60)
  if (hours < 36) return hours === 1 ? "1 ora fa" : `${hours} ore fa`
  const days = Math.round(hours / 24)
  return days === 1 ? "1 giorno fa" : `${days} giorni fa`
}

function hourLabel(value, fallback) {
  const hour = Number(value)
  return Number.isInteger(hour) && hour >= 0 && hour <= 23 ? `${pad(hour)}:00` : fallback
}

function readableHour(value, fallback) {
  const match = /^(\d{1,2})(?::(\d{2}))?$/.exec(String(value ?? "").trim())
  return match ? `${match[1].padStart(2, "0")}:${match[2] || "00"}` : fallback
}

function has(value) {
  return typeof value === "number" && Number.isFinite(value)
}

function thousands(value) {
  return String(Math.round(value)).replace(/\B(?=(\d{3})+(?!\d))/g, ".")
}

function duration(minutes) {
  const hours = Math.floor(minutes / 60)
  const rest = Math.round(minutes % 60)
  return hours ? `${hours} h ${pad(rest)} min` : `${rest} min`
}

function summaries(count) {
  return count === 1 ? "1 riepilogo" : `${count} riepiloghi`
}

// Server and network errors in plain words; the raw text stays in the
// technical details.
function humanError(error, pairing = false) {
  const status = Number(error?.status) || 0
  if (!status) {
    if (/HTTPS|6 cifre|indirizzo/i.test(error?.message || "")) return error.message
    return "Il telefono non è riuscito a raggiungere ZittoAndCorri. Controlla la connessione a internet e l'indirizzo."
  }
  if (pairing && status >= 400 && status < 500) return "Codice non valido, scaduto o già usato. Generane uno nuovo in ZittoAndCorri."
  if (status === 401) return "ZittoAndCorri ha revocato l'accesso di questo orologio. Collegalo di nuovo con un codice nuovo."
  if (status >= 500) return "ZittoAndCorri non ha risposto correttamente. Di solito si risolve da solo: riprova più tardi."
  return "ZittoAndCorri non ha accettato i dati inviati. Se si ripete, guarda i dettagli tecnici in fondo."
}

// ---------- sections ----------

function statusCard({ lastSync, lastError, watch }) {
  const lastSyncDate = toDate(lastSync)
  const failing = lastError && (!lastSyncDate || toDate(lastError.at) > lastSyncDate)
  const stale = !lastSyncDate || Date.now() - lastSyncDate.getTime() > STALE_AFTER
  const queue = watch?.queue || 0

  let tone = "ok"
  let title = "Tutto a posto"
  if (failing) {
    tone = "error"
    title = "L'ultimo invio non è riuscito"
  } else if (!lastSyncDate) {
    tone = "warn"
    title = "Nessun dato inviato finora"
  } else if (stale) {
    tone = "warn"
    title = `Nessun invio da ${ago(lastSync)?.replace(" fa", "")}`
  }
  const color = { ok: COLORS.green, warn: COLORS.amber, error: COLORS.red }[tone]
  const background = { ok: COLORS.greenSoft, warn: COLORS.amberSoft, error: COLORS.redSoft }[tone]

  const children = [
    Text({ bold: true, paragraph: true, style: { color, fontSize: "18px", margin: "0 0 6px" } }, title),
    Text({ paragraph: true, style: { color: COLORS.ink, fontSize: "14px", margin: "0 0 4px" } },
      lastSyncDate ? `Ultimo invio a ZittoAndCorri: ${ago(lastSync)} (${when(lastSync)})` : "Apri Zitto e Corri sull'orologio per il primo invio."),
  ]

  if (watch) {
    const waiting = queue > 0
      ? `Sull'orologio aspettano ${summaries(queue)}${watch.oldestQueuedAt ? `, il più vecchio di ${when(watch.oldestQueuedAt)}` : ""}.`
      : "Sull'orologio non c'è niente in attesa."
    children.push(Text({ paragraph: true, style: { color: COLORS.ink, fontSize: "14px", margin: "0 0 4px" } }, waiting))
    children.push(Text({ paragraph: true, style: { color: COLORS.muted, fontSize: "12px", margin: "0" } },
      `Stato dell'orologio aggiornato ${ago(watch.reportedAt) || "—"}: si aggiorna ogni volta che apri l'app sull'orologio.`))
  }

  if (failing) {
    children.push(Text({ paragraph: true, style: { color: COLORS.red, fontSize: "13px", margin: "10px 0 0", lineHeight: "1.45" } },
      `${humanError(lastError)} I dati restano sull'orologio e ripartono al prossimo invio.`))
  } else if (tone === "warn" && lastSyncDate) {
    children.push(Text({ paragraph: true, style: { color: COLORS.amber, fontSize: "13px", margin: "10px 0 0", lineHeight: "1.45" } },
      "Apri Zitto e Corri sull'orologio con il telefono vicino: invia tutto quello che è in attesa."))
  }
  return card(children, { background, border: "none" })
}

function scheduleCard({ morning, evening, watch }) {
  const autoOpen = watch?.lastAutoOpen
  // The page opens by itself five minutes after the morning capture (SEND_MINUTE on the watch).
  const sendAt = /^\d{1,2}:00$/.test(String(morning)) ? String(morning).replace(":00", ":05") : "Dopo la mattina"
  let autoNote = "L'orologio apre Zitto e Corri per qualche secondo, invia tutto quello che è in attesa e la richiude da solo."
  if (autoOpen?.at) {
    const what = autoOpen.source === "test" ? "Ultima prova" : "Ultima volta"
    autoNote += autoOpen.openedAt
      ? ` ${what}: ${when(autoOpen.openedAt)}, riuscita.`
      : ` ${what} ${when(autoOpen.at)}: l'app non si è aperta${autoOpen.method === "none" ? " (l'orologio non lo permette)" : ""}.`
  }
  return card([
    heading("Quando si sincronizza"),
    body("L'orologio salva i tuoi dati in un riepilogo anche ad app chiusa. Per arrivare a ZittoAndCorri il riepilogo passa dal telefono via Bluetooth, e questo avviene solo con l'app aperta sull'orologio.", { margin: "0 0 6px" }),
    line(morning, "Salva un riepilogo della mattina."),
    line(sendAt, autoNote),
    line(evening, "Salva il riepilogo della giornata. Parte con l'invio della mattina dopo."),
    line("App aperta", "Ogni volta che apri Zitto e Corri o tocchi il widget Oggi, invia tutto quello che è in attesa.", true),
    body(`Coda: i riepiloghi non ancora inviati aspettano sull'orologio, fino a ${QUEUE_MAX}. Oltre, i più vecchi vengono scartati.`, { margin: "10px 0 0", fontSize: "12px" }),
  ])
}

function contentCard() {
  return card([
    heading("Cosa viene inviato"),
    line("Sonno", "Durata, fasi, punteggio e pisolini."),
    line("Cuore", "Battito a riposo, ultimo e massimo della giornata."),
    line("Benessere", "Stress e ossigeno nel sangue."),
    line("Giornata", "Passi, calorie, ore in piedi e PAI."),
    line("Forma", "Carico di allenamento, VO₂ max, tempo di recupero e zone cardio."),
    line("Profilo", "Età, altezza, peso, sesso e modello dell'orologio.", true),
    body("Servono a ZittoAndCorri per capire quanto hai recuperato e adattare il piano. Non vengono inviati GPS né allenamenti: le corse arrivano dai file FIT e GPX.", { margin: "10px 0 0", fontSize: "12px" }),
  ])
}

function lastSentCard(summary) {
  if (!summary) return null
  const rows = []
  if (has(summary.sleepMinutes)) {
    rows.push(["Sonno", `${duration(summary.sleepMinutes)}${has(summary.sleepScore) ? ` · punteggio ${summary.sleepScore}` : ""}`])
  }
  if (has(summary.restingHr)) rows.push(["Battito a riposo", `${summary.restingHr} bpm`])
  if (has(summary.stress)) rows.push(["Stress", `${summary.stress} su 100`])
  if (has(summary.spo2)) rows.push(["Ossigeno nel sangue", `${summary.spo2}%`])
  if (has(summary.steps)) rows.push(["Passi", thousands(summary.steps)])
  if (has(summary.pai)) rows.push(["PAI", String(Math.round(summary.pai))])
  if (has(summary.trainingLoad)) rows.push(["Carico di allenamento", String(summary.trainingLoad)])
  if (has(summary.vo2Max)) rows.push(["VO₂ max", String(summary.vo2Max)])
  if (!rows.length) return null
  return card([
    heading("Ultimi valori inviati"),
    body(`Misurati ${when(summary.capturedAt)}.`, { margin: "0 0 4px" }),
    ...rows.map(([label, value], index) => valueRow(label, value, index === rows.length - 1)),
  ])
}

function syncCard(storage) {
  return card([
    Button({
      label: "Sincronizza ora",
      color: "primary",
      style: { ...BUTTON, background: COLORS.blue },
      onClick: () => action(storage, "sync_action"),
    }),
    body("Funziona solo se Zitto e Corri è aperta sull'orologio. Di solito non serve: basta aprire l'app sull'orologio.", { fontSize: "12px", margin: "8px 0 0", textAlign: "center" }),
  ])
}

function connectCard(storage, pairResult, status, lastError) {
  const failed = pairResult && !pairResult.ok
  const known = /^(Richiesta inviata|Collegamento in corso|Scollegato|Collegato)/.test(status)
  return card([
    heading("Collega l'orologio"),
    line("1", "In ZittoAndCorri apri Impostazioni → Collegamenti → Zepp OS e genera un codice. Vale 5 minuti."),
    line("2", "Scrivi qui sotto l'indirizzo di ZittoAndCorri e il codice, poi tocca Collega."),
    line("3", "Apri Zitto e Corri sull'orologio: completa il collegamento da solo.", true),
    View({ style: { height: "10px" } }, []),
    TextInput({
      label: "Indirizzo di ZittoAndCorri",
      placeholder: "https://il-tuo-dominio.it",
      value: storage.getItem("api_origin") || "",
      onChange: (value) => storage.setItem("api_origin", value.trim()),
      labelStyle: { color: COLORS.ink, fontWeight: "600" },
    }),
    TextInput({
      label: "Codice di 6 cifre",
      placeholder: "123456",
      bold: true,
      value: storage.getItem("pairing_code") || "",
      onChange: (value) => storage.setItem("pairing_code", value.replace(/\D/g, "").slice(0, 6)),
      labelStyle: { color: COLORS.ink, fontWeight: "600" },
    }),
    Button({
      label: "Collega",
      color: "primary",
      style: { ...BUTTON, background: COLORS.blue, marginTop: "8px" },
      onClick: () => {
        // Immediate feedback: the phone service may only start when the app on
        // the watch is open, and it completes the request afterwards.
        storage.removeItem("pair_result")
        storage.setItem("connection_status", "Richiesta inviata. Apri Zitto e Corri sull'orologio per completare.")
        action(storage, "pair_action")
      },
    }),
    ...(failed
      ? [Text({ paragraph: true, style: { color: COLORS.red, fontSize: "13px", margin: "10px 0 0", lineHeight: "1.45" } }, humanError(pairResult, true))]
      : known
        ? [body(status, { fontSize: "12px", margin: "10px 0 0", textAlign: "center" })]
        : lastError
          ? [Text({ paragraph: true, style: { color: COLORS.red, fontSize: "13px", margin: "10px 0 0", lineHeight: "1.45" } }, humanError(lastError))]
          : []),
  ])
}

function technicalCard(storage, show) {
  const children = [
    Toggle({
      label: "Mostra dettagli tecnici (per assistenza)",
      value: show,
      onChange: (value) => storage.setItem("show_diagnostics", value ? "true" : "false"),
    }),
  ]
  if (!show) return card(children)

  const pairRequestedAt = storage.getItem("pair_action")
  if (storage.getItem("paired") === "true") {
    children.push(
      View({ style: { height: "12px" } }, []),
      Button({
        label: "Prova l'apertura automatica",
        color: "secondary",
        style: BUTTON,
        onClick: () => action(storage, "test_open_action"),
      }),
      body("Con Zitto e Corri aperta sull'orologio: l'app si chiude e dopo circa 15 secondi dovrebbe riaprirsi da sola, come ogni mattina. Se non si riapre, l'apertura automatica non funziona su questo orologio.", { fontSize: "12px", margin: "8px 0 0" }),
    )
  }
  const pairHandled = pairRequestedAt && storage.getItem("pair_handled") === pairRequestedAt
  const pairResult = parseJson(storage.getItem("pair_result"))
  const servicePolyfill = storage.getItem("service_polyfill") || ""
  const serviceInitError = storage.getItem("service_init_error") || ""
  const watch = parseJson(storage.getItem("watch_state"))
  children.push(
    Text({ paragraph: true, style: { color: COLORS.ink, fontSize: "12px", lineHeight: "1.55", margin: "12px 0" } },
      `Ultimo messaggio: ${storage.getItem("connection_status") || "—"}\n` +
      `Servizio telefono caricato: ${storage.getItem("service_loaded_at") || "mai"}${servicePolyfill ? ` (sostituiti: ${servicePolyfill})` : ""}\n` +
      (serviceInitError ? `Errore di avvio: ${serviceInitError}\n` : "") +
      `Servizio avviato: ${storage.getItem("service_started_at") || "mai"} (motivo: ${storage.getItem("service_launch_reason") || "—"})\n` +
      `Collega premuto: ${pairRequestedAt ? new Date(Number(pairRequestedAt)).toISOString() : "mai"} · preso in carico: ${pairRequestedAt ? (pairHandled ? "sì" : "no") : "—"}\n` +
      `Esito collegamento: ${pairResult ? (pairResult.ok ? `riuscito ${pairResult.at}` : `fallito ${pairResult.at}: ${pairResult.error}`) : "nessun tentativo"}\n` +
      `Apertura automatica: ${watch?.lastAutoOpen ? JSON.stringify(watch.lastAutoOpen) : "mai"}\n` +
      `Ultima raccolta: ${watch?.lastCapture ? JSON.stringify(watch.lastCapture) : "—"}`),
    Text({ paragraph: true, style: { color: COLORS.muted, fontSize: "12px", margin: "0 0 12px" } },
      `Ultimo tentativo: ${storage.getItem("diagnostic_attempt_at") || "mai"}\n` +
      `HTTP: ${storage.getItem("diagnostic_http_status") || "—"} · ${storage.getItem("diagnostic_payload_size") || "0"} byte\n` +
      `Endpoint: ${storage.getItem("diagnostic_endpoint") || "—"}`),
    copyField("Risposta del server", storage.getItem("diagnostic_response"), 7),
    copyField("Dati inviati (JSON)", storage.getItem("diagnostic_payload"), 14),
    body("Contengono dati di salute, mai il token di accesso. Controllali prima di condividerli.", { fontSize: "11px", margin: "8px 0" }),
    Button({
      label: "Cancella dettagli tecnici",
      color: "secondary",
      style: BUTTON,
      onClick: () => {
        for (const key of ["payload", "payload_size", "response", "attempt_at", "http_status", "endpoint"]) {
          storage.removeItem(`diagnostic_${key}`)
        }
      },
    }),
  )
  return card(children)
}

function disconnectCard(storage) {
  return card([
    Button({
      label: "Scollega l'orologio",
      color: "secondary",
      style: BUTTON,
      onClick: () => action(storage, "disconnect_action"),
    }),
    body("Toglie l'accesso a questo orologio, ferma le raccolte e svuota la coda. I dati già inviati restano in ZittoAndCorri.", { fontSize: "12px", margin: "8px 0 0" }),
  ])
}

// ---------- page ----------

AppSettingsPage({
  build(props) {
    const storage = props.settingsStorage
    const paired = storage.getItem("paired") === "true"
    const watch = parseJson(storage.getItem("watch_state"))
    const morning = watch?.schedule
      ? hourLabel(watch.schedule.morning, "08:00")
      : readableHour(storage.getItem("schedule_morning"), "08:00")
    const evening = watch?.schedule
      ? hourLabel(watch.schedule.evening, "23:00")
      : readableHour(storage.getItem("schedule_evening"), "23:00")

    const sections = paired
      ? [
          statusCard({
            lastSync: storage.getItem("last_sync"),
            lastError: parseJson(storage.getItem("last_error")),
            watch,
          }),
          scheduleCard({ morning, evening, watch }),
          lastSentCard(parseJson(storage.getItem("last_sent_summary"))),
          contentCard(),
          syncCard(storage),
          technicalCard(storage, storage.getItem("show_diagnostics") === "true"),
          disconnectCard(storage),
        ]
      : [
          connectCard(
            storage,
            parseJson(storage.getItem("pair_result")),
            storage.getItem("connection_status") || "",
            parseJson(storage.getItem("last_error")),
          ),
          contentCard(),
          technicalCard(storage, storage.getItem("show_diagnostics") === "true"),
        ]

    return View({ style: { background: COLORS.canvas, padding: "16px", color: COLORS.ink } }, [
      Text({ bold: true, paragraph: true, style: { color: COLORS.ink, fontSize: "24px", margin: "6px 2px 2px" } }, "Zitto e Corri"),
      Text({ paragraph: true, style: { color: COLORS.muted, fontSize: "14px", margin: "0 2px 16px", lineHeight: "1.45" } },
        "Porta sonno, recupero e attività del tuo Amazfit nel tuo allenatore ZittoAndCorri."),
      ...sections.filter(Boolean),
      Text({ align: "center", paragraph: true, style: { color: COLORS.muted, fontSize: "11px", margin: "4px 0 16px" } },
        `Impostazioni v${APP_VERSION} · servizio telefono v${storage.getItem("service_version") || "?"}`),
    ])
  },
})
