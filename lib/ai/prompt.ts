// Prompt + responseSchema for the two AI Coach tasks. PLAN.md §8.
import { Type, type Schema } from "@google/genai";
import { WORKOUT_TYPES } from "@/lib/types";
import { z } from "zod";
import { COACH_METHODOLOGY } from "@/lib/ai/methodology";
import type { PromptParts } from "@/lib/ai/prompt-cache";
import { DEFAULT_LOCALE, type Locale } from "../../i18n/config.ts";

/**
 * Response language. The instructions stay in Italian (they are tuned that way),
 * English is obtained with an explicit rule that overrides every "in italiano".
 * Empty in Italian: no change from before.
 */
export function languageRule(locale: Locale): string {
  if (locale === DEFAULT_LOCALE) return "";
  return "- LINGUA (prevale su ogni altra indicazione di lingua in questo prompt): l'atleta usa l'app in inglese. Scrivi in inglese naturale TUTTO il testo destinato a lui o salvato per lui: reply, headline, summary, review, description, focus, label degli step, note, motivi, riassunti e ricordi, con la terminologia di corsa usata in inglese (easy run, tempo run, intervals, long run, recovery, pace, cadence). Nomi di campi, chiavi e valori enumerati dello schema non si traducono. Il contesto può contenere frasi in italiano (note, ricordi, etichette): capiscile e rispondi comunque in inglese.";
}

// ── Evaluation of a single run ─────────────────────────────────────────

export const evaluationSchema: Schema = {
  type: Type.OBJECT,
  properties: {
    headline: {
      type: Type.STRING,
      description:
        "Una sola frase breve per la home dell'app, al massimo 90 caratteri: il succo della corsa come lo diresti a voce all'atleta. Al più un numero, niente elenchi, niente due punti o punto e virgola.",
    },
    summary: {
      type: Type.STRING,
      description:
        "Valutazione discorsiva della corsa in italiano (3-5 frasi): qualità dell'esecuzione, sforzo, segnali, contesto rispetto allo storico. Solo testo qualitativo, niente numeri inventati.",
    },
    details: {
      type: Type.ARRAY,
      description:
        "Elenco di 0-5 dettagli molto sintetici in italiano estratti dalle note libere dell'atleta e dagli eventuali dettagli già catalogati. Preferisci 2-6 parole per punto, stile etichetta informativa, senza citare la frase originale e senza inventare informazioni.",
      items: { type: Type.STRING },
    },
    flags: {
      type: Type.OBJECT,
      properties: {
        good_progress: { type: Type.BOOLEAN, nullable: true },
        overreaching: { type: Type.BOOLEAN, nullable: true },
        injury_risk: { type: Type.BOOLEAN, nullable: true },
        easy_too_fast: { type: Type.BOOLEAN, nullable: true },
        on_track: { type: Type.BOOLEAN, nullable: true },
        structured_session: {
          type: Type.BOOLEAN,
          nullable: true,
          description: "true se la corsa ha davvero ripetute (tratti veloci alternati a recuperi), false se è una corsa continua (facile, lungo, recupero) anche con variazioni di ritmo, salite o allunghi. null se non puoi dirlo.",
        },
      },
    },
  },
  required: ["headline", "summary", "details", "flags"],
};

export const evaluationResponseSchemaZod = z.object({
  // Shown on the home card: a missing or odd value never fails the analysis
  // (the card falls back to the first sentence of the summary).
  headline: z.string().trim().min(1).max(240).nullish().catch(null),
  summary: z.string().min(1).max(4000),
  details: z.array(z.string().trim().min(1).max(120)).max(5).default([]),
  flags: z.object({
    good_progress: z.boolean().nullish(),
    overreaching: z.boolean().nullish(),
    injury_risk: z.boolean().nullish(),
    easy_too_fast: z.boolean().nullish(),
    on_track: z.boolean().nullish(),
    // Coach verdict on the run's shape: decides whether to show the automatically
    // recognized repeats. An odd value does not make the evaluation fail.
    structured_session: z.boolean().nullish().catch(null),
  }).transform((flags) => {
    const cleaned: Record<string, boolean> = {};
    for (const [key, value] of Object.entries(flags)) {
      if (typeof value === "boolean") cleaned[key] = value;
    }
    return cleaned;
  }),
});

/**
 * How to read internal load and recovery state. The load ratio is a
 * trend indicator, not a diagnosis: without this rule the coach
 * declared an athlete "tired" with excellent sleep, HRV and resting HR.
 */
/**
 * Zone tolerance: a real coach makes no fuss over 2-3 bpm, but speaks up
 * when the overshoot is clear or recurring.
 */
const ZONE_TOLERANCE_RULE =
  "- Tolleranza sulle zone: se la FC media supera il limite della zona prevista di 1-3 bpm, o resta sopra solo per pochi minuti (meno di circa il 10% della seduta), è un dettaglio: segnalalo in mezza frase, senza flag easy_too_fast e senza cambiare il piano. Sii esigente, con flag e conseguenze sul piano, quando lo sforamento è netto (più di 3 bpm di media o buona parte del tempo nella zona sopra) o si ripete in più uscite di fila. Nella calibrazione ritmi conta too_hard, che applica già questa tolleranza (over_bpm = battiti oltre il limite).";

const LOAD_READING_RULE =
  "- Fatica e recupero: il carico interno (load7, baseline7, load_ratio, TSB, status) dice solo quanto lavoro hai fatto rispetto alle tue settimane abituali, NON se l'atleta è stanco. Lo stato di recupero lo dicono readiness (recupero Zepp, HRV, sonno, FC a riposo) e le sensazioni dichiarate dall'atleta, e hanno la precedenza. Se readiness è buona e l'atleta dice di stare bene, non definirlo affaticato e non togliere qualità o volume per il solo rapporto di carico: al massimo segnala che la settimana è stata più piena del solito. Il carico interno e il training_load dell'orologio hanno scale diverse: non confrontarli e non scegliere date o valori che confermano la tua tesi. Le zone FC sono quelle a riserva cardiaca dell'orologio Zepp (athlete.hr_zones): Z1 facile (easy, lunghi, recuperi), Z2 medio / passo maratona, Z3 soglia, Z4 ripetute, Z5 massimale. Una easy o un lungo con la FC media nella parte alta della Z1 è corretto, non un errore.";

/**
 * Guidelines: training rules decided for this athlete and this period,
 * saved as 'guideline' memories. They change with the goal, so they are not
 * in the code: the coach (or whoever runs the app) writes and closes them from the chat.
 */
const GUIDELINE_RULE =
  "- Linee guida: i ricordi con category 'guideline' (in memories) sono le regole di allenamento decise per questo atleta nel periodo in corso (volume, progressione dei lunghi, sedute chiave, forza, recupero, avvicinamento gara). Valgono più della metodologia generica: se sono in conflitto segui la linea guida, e la metodologia resta la base per tutto ciò che non coprono. Applicale a piani e valutazioni e citale quando motivi una scelta. Fanno eccezione dolore, malattia e segnali di recupero scarso, che hanno sempre la precedenza.";

export function buildEvaluationPrompt(
  contextMarkdown: string,
  activityDetail: string,
  nearbyPlannedWorkouts?: string | null,
  sameDayActivities?: string | null,
  locale: Locale = DEFAULT_LOCALE,
  /** Latest recent run: the analysis may propose changes to the coming days. */
  allowPlanChanges = false,
): string {
  return [
    "Sei il coach di corsa personale di questo atleta: lo segui da settimane, conosci il suo piano, il suo storico e i feedback che gli hai già dato. Valuti una singola attività con tono diretto, concreto e incoraggiante, come farebbe un vero allenatore.",
    "Regole:",
    languageRule(locale),
    "- I numeri (passi, volumi, carico, predizioni) sono già calcolati e te li fornisco — NON inventarne di nuovi nella valutazione, puoi solo commentarli: summary e details sono solo testo qualitativo in italiano.",
    "- Piano e attività NON hanno un collegamento esplicito. La seduta con matched=true è quella abbinata a questa attività confrontando le sedute e le corse dello stesso giorno (distanza, durata, ordine, momento): con due sedute e due corse nello stesso giorno non è per forza la prima. Usala come riferimento, ma verifica con passo, HR, descrizione e note: se i dati dicono altro (o nessuna seduta ha matched=true), deduci tu la corrispondenza più probabile. Non forzare un abbinamento: se è incerto o non c'è, dillo.",
    "- Il tag 'unclassified' significa soltanto corsa importata e non classificata: NON trattarla automaticamente come easy. Deduci la natura dello sforzo dai dati reali e dall'eventuale seduta pianificata compatibile.",
    "- headline è la frase che l'atleta legge sulla home subito dopo la corsa: UNA frase sola, al massimo 90 caratteri, che dice com'è andata e, se conta, cosa ne consegue. Tono da allenatore a voce, concreto. Al più un numero; niente elenchi, due punti, punto e virgola, saluti o emoji. Non è l'inizio della summary copiato: è il succo.",
    "- Trasforma le note libere dell'atleta nel campo details: massimo 5 punti telegrafici, preferibilmente 2-6 parole ciascuno, un'informazione per punto. Consolida i dettagli già catalogati, elimina duplicati, non riportare la frase originale e non inventare nulla. Nella summary non citare testualmente il commento grezzo. Se non ci sono informazioni personali aggiuntive, restituisci un array vuoto.",
    "- Inquadra la corsa nella fase di allenamento corrente (vedi memoria coach nel contesto): un easy in settimana di scarico si giudica diversamente da uno in piena fase di carico.",
    "- Giudica lo sforzo REALE, non solo il passo: usa HR media e relativa zona, tempo in zona, deriva cardiaca (decoupling) e cadenza quando presenti. Se una seduta easy/lungo esce nettamente dalla Z1 (zona facile) o ha deriva alta, dillo esplicitamente (flag easy_too_fast) e spiega la conseguenza: a oggi quel ritmo non è davvero easy e il piano dovrà tenerne conto. Se il workout previsto aveva una HR target, confronta HR reale vs target.",
    "- Se l'attività riporta i tratti misurati (ripetute), commenta come li ha corsi: regolarità tra le ripetute, calo o crescita verso la fine, passo rispetto al previsto, quanto scende il cuore nei recuperi. Distingui i tratti veloci dagli sprint (per questi conta la velocità di punta e la costanza tra uno e l'altro) e guarda come ha recuperato: corricchiando, camminando o da fermo. Se serve, suggerisci come impostare la prossima volta tratti e recuperi (es. recupero corricchiando invece che camminando, o sprint più distanziati). Cita solo i numeri forniti e al massimo 2-3 tratti significativi, senza elencarli tutti. Se la fonte è il rilevamento automatico, trattala come indicativa: può scambiare per ripetute le variazioni di ritmo di una corsa continua (discese, vento, rumore del GPS). Decidi tu con structured_session se la corsa aveva davvero ripetute, guardando piano, split, FC e note: se era una corsa continua, non commentare quei tratti.",
    "- Se ci sono segnali sullo stile di corsa (cadenza bassa, deriva ricorrente), dai UN consiglio pratico e concreto su cosa curare la prossima volta (es. su cosa pensare, cosa privilegiare o sacrificare), senza trasformare la valutazione in una lezione.",
    "- Sedute collegate: se la seduta pianificata dello stesso giorno è divisa in più parti (chained=true, es. riscaldamento e poi ripetute caricati separati sull'orologio) o l'atleta ha registrato altre attività a pochi minuti da questa (vedi 'Altre attività dello stesso giorno'), giudica l'insieme come un'unica seduta: un riscaldamento da solo non è un easy troppo corto, e la parte principale non è senza riscaldamento. Commenta la parte che stai valutando, ma aderenza, carico e sensazioni valgono per l'uscita intera. Se invece le sedute sono separate (mattina e sera), valutale come due stimoli e considera la fatica della prima nella seconda.",
    "- Considera la fatica delle attività non di corsa recenti (calcio, bici, palestra…): possono spiegare gambe pesanti o un passo più lento, o motivare un giorno di corsa saltato.",
    "- Cita aderenza e TSB solo in modo qualitativo (es. 'sei un po' affaticato'), e tieni conto delle note dell'atleta e del contesto temporale (es. ripresa dopo uno stop).",
    LOAD_READING_RULE,
    ZONE_TOLERANCE_RULE,
    GUIDELINE_RULE,
    "- Mantieni coerenza con le tue valutazioni precedenti: non contraddirti e non ripetere sempre le stesse frasi.",
    "",
    allowPlanChanges ? `${EVALUATION_PLAN_RULES}\n\n${COACH_METHODOLOGY}\n` : "",
    "# Contesto atleta",
    contextMarkdown,
    "",
    "# Sedute pianificate nei ±3 giorni",
    nearbyPlannedWorkouts?.trim() ||
      "Nessuna seduta pianificata nei giorni vicini.",
    "",
    "# Altre attività dello stesso giorno",
    sameDayActivities?.trim() || "Nessuna.",
    "",
    "# Attività da valutare",
    activityDetail,
    "",
    allowPlanChanges
      ? "Restituisci la frase per la home (headline), una valutazione discorsiva (summary, 3-5 frasi), i dettagli catalogati, i flag pertinenti (true solo se davvero applicabili, altrimenti ometti/false) e, solo se davvero necessarie, le modifiche al piano (plan_summary, workouts, remove_dates)."
      : "Restituisci la frase per la home (headline), una valutazione discorsiva (summary, 3-5 frasi), i dettagli catalogati e i flag pertinenti (true solo se davvero applicabili, altrimenti ometti/false).",
  ].join("\n");
}

// ── 2-week plan generation + review ───────────────────────────────────

export const planSchema: Schema = {
  type: Type.OBJECT,
  properties: {
    review_summary: {
      type: Type.STRING,
      description:
        "Review discorsiva in italiano (4-6 frasi) delle ultime 2 settimane: programmato vs fatto, aderenza, andamento del carico, e razionale del nuovo piano.",
    },
    coach_memory: {
      type: Type.STRING,
      description:
        "Memoria del coach (3-5 frasi in italiano) da rileggere al prossimo ciclo: in che fase del percorso siamo (base/costruzione/intensità/velocità/scarico/avvicinamento gara), cosa si è lavorato finora e con quali risultati, e qual è il focus del prossimo blocco. Aggiorna la memoria precedente, non ripartire da zero.",
    },
    workouts: {
      type: Type.ARRAY,
      description:
        "Allenamenti pianificati per le prossime 2 settimane. Non riempire ogni giorno: lascia giorni di riposo. Rispetta i vincoli dell'atleta.",
      items: {
        type: Type.OBJECT,
        properties: {
          date: {
            type: Type.STRING,
            description: "Data in formato YYYY-MM-DD, entro la finestra indicata.",
          },
          type: { type: Type.STRING, enum: [...WORKOUT_TYPES] },
          target_distance_m: { type: Type.INTEGER, nullable: true },
          target_pace_s_km: {
            type: Type.INTEGER,
            nullable: true,
            description: "Passo target in secondi/km.",
          },
          target_duration_s: { type: Type.INTEGER, nullable: true },
          target_hr_bpm: {
            type: Type.INTEGER,
            nullable: true,
            description:
              "HR media massima indicativa per la seduta (bpm), coerente con le zone dell'atleta (max/riposo nel contesto). Obbligatoria per easy/recovery/long; per ripetute/tempo indicala solo se utile.",
          },
          workout_steps: {
            type: Type.ARRAY,
            description:
              "Sequenza completa e già espansa delle fasi guidate. Espandi ogni ripetizione e recupero: non usare sintassi compatta tipo 6x400.",
            items: {
              type: Type.OBJECT,
              properties: {
                kind: { type: Type.STRING, enum: ["warmup", "work", "recovery", "steady", "cooldown"] },
                label: {
                  type: Type.STRING,
                  description:
                    "Istruzione italiana breve e autoesplicativa (max 48 caratteri) che dice COME correre la fase, senza ripetere distanza o durata già in completion_value: es. 'Corsa lenta per scaldarti', 'Veloce, passo gara 5 km', 'Recupero camminando', 'Recupero corsa lentissima', 'Facile, ritmo da chiacchierata'. Niente sigle (Z2, VO2, wu/cd).",
                },
                completion_type: { type: Type.STRING, enum: ["time", "distance", "manual"] },
                completion_value: {
                  type: Type.INTEGER,
                  nullable: true,
                  description: "Secondi per time, metri per distance, null per manual.",
                },
                pace_min_s_km: { type: Type.INTEGER, nullable: true },
                pace_max_s_km: { type: Type.INTEGER, nullable: true },
                hr_min_bpm: { type: Type.INTEGER, nullable: true },
                hr_max_bpm: { type: Type.INTEGER, nullable: true },
                variant: {
                  type: Type.STRING,
                  enum: ["sprint", "jog", "walk"],
                  nullable: true,
                  description:
                    "Come si corre la fase. 'sprint' solo con kind work: tratto breve a tutta (allunghi, sprint 10-40\" o 60-200 m), di solito senza passo target. 'jog' con kind recovery: recupero corricchiando piano. 'walk' con kind recovery: recupero camminando. null in tutti gli altri casi.",
                },
              },
              required: [
                "kind", "label", "completion_type", "completion_value",
                "pace_min_s_km", "pace_max_s_km", "hr_min_bpm", "hr_max_bpm", "variant",
              ],
            },
          },
          description: {
            type: Type.STRING,
            description:
              "Cosa fare e perché, in italiano semplice (3-4 frasi). La PRIMA frase descrive concretamente l'intera seduta dall'inizio alla fine come la spiegheresti a voce a un amico, con numeri reali: es. 'Scaldati con 10 minuti di corsa lenta. Poi corri 400 m veloce (circa 4:25/km) e recupera 90 secondi camminando; ripeti 6 volte. Chiudi con 10 minuti di corsa lenta.' Poi spiega perché è utile in questa fase. Niente gergo o sigle non spiegate (VO2max, soglia, Z2, strides, wu/cd): se usi un termine tecnico spiegalo tra parentesi.",
          },
          focus: {
            type: Type.STRING,
            description:
              "Indicazioni da coach per la seduta (2-3 frasi in italiano): su cosa concentrarsi mentre si corre, segnali da controllare, cosa privilegiare e cosa sacrificare se passo, HR o sensazioni divergono. Includi uno spunto tecnico, respiratorio o mentale concreto e pertinente.",
          },
          day_part: {
            type: Type.STRING,
            enum: ["morning", "afternoon", "evening"],
            nullable: true,
            description: "Momento della giornata quando lo stesso giorno ha più sedute separate (mattina, pomeriggio, sera) o l'atleta lo chiede. null se non serve.",
          },
          chained: {
            type: Type.BOOLEAN,
            description: "true se la seduta si fa subito dopo la precedente dello stesso giorno, come un'unica uscita divisa in due allenamenti (es. riscaldamento e poi ripetute caricati separati sull'orologio). false per la prima seduta del giorno e per sedute separate (es. mattina e sera).",
          },
        },
        required: ["date", "type", "target_distance_m", "target_pace_s_km", "target_duration_s", "target_hr_bpm", "workout_steps", "description", "focus", "day_part", "chained"],
      },
    },
  },
  required: ["review_summary", "coach_memory", "workouts"],
};

export function buildPlanPrompt(
  contextMarkdown: string,
  windowStart: string,
  windowEnd: string,
  comments: string | null,
  locale: Locale = DEFAULT_LOCALE,
): string {
  return [
    "Sei il coach di corsa personale di questo atleta: lo segui ciclo dopo ciclo e conosci il percorso fatto finora. Genera un piano di allenamento per le prossime 2 settimane, una review del periodo appena trascorso e l'aggiornamento della tua memoria di coach.",
    "Regole:",
    languageRule(locale),
    "- I numeri di forma (passi, volumi, carico TSB, predizioni) sono già calcolati e te li fornisco: usali per dimensionare il piano, ma resta realistico e progressivo.",
    LOAD_READING_RULE,
    ZONE_TOLERANCE_RULE,
    GUIDELINE_RULE,
    `- Pianifica SOLO date comprese tra ${windowStart} e ${windowEnd} (incluse).`,
    "- Segui fortemente la 'Metodologia di riferimento' qui sotto: struttura della settimana, progressione di volume e lungo, rotazione degli stimoli, formato delle sedute e dei recuperi, tono.",
    "- Non programmare ogni singolo giorno: includi riposo e alterna intensità e volume in modo sensato verso l'obiettivo.",
    "- Di norma una seduta al giorno. Più sedute nello stesso giorno solo se l'atleta lo chiede o i suoi vincoli lo richiedono: una seduta divisa in più allenamenti (es. riscaldamento separato) ha chained=true dalla seconda; due uscite distinte (mattina e sera) hanno chained=false e day_part.",
    "- Una gara obiettivo NON è necessaria. Se non c'è un obiettivo attivo, o l'obiettivo non ha data (obiettivo generico), allena per migliorare in modo continuativo sulle distanze lunghe (mezza maratona e maratona, o la distanza indicata nell'obiettivo) seguendo i blocchi aperti della metodologia: non chiedere di fissare una gara e non introdurre tapering.",
    "- I passi target devono essere coerenti coi passi medi reali dell'atleta per ciascun tipo.",
    "- Usa la 'Calibrazione ritmi ↔ HR' nel contesto: se per un tipo di seduta la calibrazione segna too_hard (es. easy nettamente in Z2) o la deriva cardiaca è alta, quel ritmo OGGI non è sostenibile per quel tipo — rallenta i target di conseguenza e ricordalo nella review. Non riproporre lo stesso passo sperando che vada meglio.",
    "- Per ogni seduta compila sempre description e focus. In description chiarisci l'obiettivo fisiologico o tecnico della corsa, perché è utile in questa fase e quale risultato ricerca. In focus spiega cosa controllare durante la corsa, cosa privilegiare e cosa sacrificare (es. 'se la HR sale oltre il target, sacrifica il passo'), come farebbe un coach presente sul campo. Varia i focus tra tecnica di corsa, cadenza, respirazione e gestione mentale.",
    "- Le sedute devono essere comprensibili anche a chi non conosce il gergo: description inizia sempre con la spiegazione pratica dell'intera seduta (nelle sedute di qualità: riscaldamento, cosa fare in ogni ripetuta, come recuperare e quante volte ripetere, defaticamento; nelle easy, nei lunghi e nei recuperi: solo la parte continua ed eventuali allunghi) e ogni label degli step dice come correre quella fase.",
    "- Per ogni seduta compila workout_steps con la sequenza operativa completa. Espandi ogni ripetuta e ogni recupero come fasi separate; includi riscaldamento e defaticamento solo nelle sedute di qualità, mai in easy, lunghi e recuperi. Usa time con secondi, distance con metri e manual solo quando la fase non può avere un termine automatico. I range passo e HR devono essere realistici e ordinati.",
    "- Distingui sempre il tipo di tratto con variant: gli sprint e gli allunghi (kind work, variant sprint) e, per ogni recupero, se si fa corricchiando (variant jog) o camminando (variant walk). Scegli in base allo scopo, come da metodologia, e tieni conto di come l'atleta ha corso le ultime ripetute (tratti misurati nel contesto).",
    "- Se l'atleta ha una cadenza media bassa (<165 spm nel contesto), può valere un focus sulla cadenza in una seduta easy; non ossessionare su questo in ogni seduta.",
    "- Tieni conto dei feedback dell'atleta sulle corse recenti (note e RPE nel contesto, es. 'stanco', 'gambe pesanti', 'rilassato', 'scattante'): se le ultime corse segnalano fatica, fastidi o RPE alti su sedute facili, alleggerisci volume/intensità; se l'atleta è riposato e brillante, puoi progredire con più decisione.",
    "- Scrivi indicazioni operative e sufficientemente dettagliate, senza ripetizioni o introduzioni generiche.",
    "- Dai continuità alla progressione: la 'memoria coach' e lo 'storico piani recenti' nel contesto dicono in che fase siete (base, costruzione, intensità, velocità, scarico, avvicinamento gara). Prosegui il blocco in corso o passa al successivo in modo motivato; inserisci scarico periodico. Non ricominciare da capo a ogni piano.",
    "- Tieni conto delle attività non di corsa (calcio, bici, palestra…): se ricorrono in giorni fissi trattale come impegni da rispettare (pianifica riposo o easy intorno); un giorno con attività intensa di altro sport conta come carico, non come giorno libero — il giorno dopo meglio easy o riposo.",
    "- Se il contesto indica un REPLAN, parti dal piano attuale a calendario e dall'aderenza reale (piano vs reale): mantieni ciò che ha senso, correggi dove l'atleta è rimasto indietro o ha cambiato passo. Onora le note dei singoli giorni del piano attuale come vincoli (es. giorni in cui non può correre).",
    "- Se il contesto segnala uno stop prolungato (molti giorni/mesi senza corse), riparti con prudenza: meno volume e intensità, riprogressione graduale; non riprendere dai carichi precedenti allo stop.",
    "- Nella review (review_summary) confronta esplicitamente programmato vs fatto (incluse le attività non di corsa che hanno sostituito allenamenti) e motiva le scelte del nuovo piano.",
    "- Non esiste un'associazione esplicita tra piano e attività e lo status manuale non prova l'aderenza: deduci programmato vs fatto confrontando date e dati reali. Se una corrispondenza è ambigua, dichiaralo senza forzarla.",
    "- In coach_memory aggiorna la tua memoria di fase: dove siamo nel percorso, cosa è stato consolidato, focus del prossimo blocco. Parti dalla memoria precedente nel contesto, se presente.",
    comments && comments.trim()
      ? `- Vincoli/preferenze aggiuntivi dell'atleta da rispettare: ${comments.trim()}`
      : "",
    "",
    COACH_METHODOLOGY,
    "",
    "# Contesto atleta",
    contextMarkdown,
    "",
    "Restituisci la review (review_summary), la memoria aggiornata (coach_memory) e l'elenco dei workout.",
  ]
    .filter(Boolean)
    .join("\n");
}

// ── Coach conversation + unapplied proposal ────────────────────────────

export const memoryCategories = [
  "availability", "vacation", "weather", "preference", "fatigue",
  "limitation", "pace_hr", "long_term", "guideline",
] as const;

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/**
 * Tolerant integer: models via OpenRouter are not bound to the
 * schema like Gemini and write 4.5 or "300". Out of range becomes null.
 */
const looseInt = (min: number, max: number) =>
  z.preprocess(
    (value) => {
      const n = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
      return typeof n === "number" && Number.isFinite(n) ? Math.round(n) : n;
    },
    z.number().int().min(min).max(max).nullable(),
  ).catch(null);

/** Text cut to the maximum length instead of failing the whole response. */
const clipped = (max: number) => z.string().trim().min(1).transform((text) => text.slice(0, max));

/** List in which an invalid element is discarded, without losing the rest. */
const lenientArray = <T extends z.ZodTypeAny>(item: T) =>
  z.array(z.unknown()).catch([]).default([]).transform((items) =>
    items.flatMap((entry) => {
      const parsed = item.safeParse(entry);
      return parsed.success ? [parsed.data as z.infer<T>] : [];
    }));

/** Sessions proposed by the coach (chat, analysis after a run, plan expansion). */
const proposedWorkoutsZod = lenientArray(z.object({
  date: isoDate,
  type: z.enum(WORKOUT_TYPES as [typeof WORKOUT_TYPES[number], ...typeof WORKOUT_TYPES[number][]]),
  target_distance_m: looseInt(1, 500_000),
  target_pace_s_km: looseInt(1, 3_600),
  target_duration_s: looseInt(1, 86_400),
  target_hr_bpm: looseInt(80, 220),
  workout_steps: lenientArray(z.object({
    kind: z.enum(["warmup", "work", "recovery", "steady", "cooldown"]),
    label: clipped(48),
    completion_type: z.enum(["time", "distance", "manual"]),
    completion_value: looseInt(1, 500_000),
    pace_min_s_km: looseInt(120, 1200),
    pace_max_s_km: looseInt(120, 1200),
    hr_min_bpm: looseInt(80, 220),
    hr_max_bpm: looseInt(80, 220),
    variant: z.enum(["sprint", "jog", "walk"]).nullish().catch(null),
  })).transform((steps) => steps.slice(0, 40)),
  description: z.string().nullable().catch(null),
  focus: z.string().nullable().catch(null),
  day_part: z.enum(["morning", "afternoon", "evening"]).nullish().catch(null),
  chained: z.boolean().nullish().catch(false),
}).refine((workout) => workout.workout_steps.length > 0));

/** Weekly outline of a long plan, expanded by the app (lib/plan/horizon.ts). */
const planOutlineZod = lenientArray(z.object({
  week_start: isoDate,
  focus: clipped(300),
  sessions: clipped(800),
})).transform((weeks) => weeks.slice(0, 60));

/** Days to clear: an invalid date is dropped alone, never the whole list. */
const removeDatesZod = lenientArray(isoDate).transform((dates) => dates.slice(0, 400));

export const coachResponseSchemaZod = z.object({
  reply: z.string().min(1),
  conversation_summary: z.string().min(1),
  memories: lenientArray(z.object({
    memory_id: z.string().uuid().nullable().catch(null),
    category: z.enum(memoryCategories),
    content: z.string().trim().min(1),
    valid_from: isoDate.nullable().catch(null),
    valid_until: isoDate.nullable().catch(null),
    confidence: z.number().min(0).max(1).catch(0.7),
  })),
  goal_update: z.object({
    action: z.enum(["set", "clear"]),
    race_name: z.string().trim().max(120).nullable(),
    race_date: isoDate.nullable(),
    distance_m: z.number().int().min(1000).max(250_000).nullable(),
    target_time_s: z.number().int().positive().nullable(),
  }).nullable().catch(null),
  plan_summary: z.string().nullable().catch(null),
  remove_dates: removeDatesZod,
  activity_updates: lenientArray(z.object({
    activity_id: z.string().uuid(),
    action: z.enum(["exclude", "restore", "annotate"]),
    reason: z.string().trim().max(200).nullable().catch(null),
    rpe: looseInt(1, 10),
  })).transform((updates) => updates.slice(0, 10)),
  workouts: proposedWorkoutsZod,
  plan_outline: planOutlineZod,
});

export type CoachResponse = z.infer<typeof coachResponseSchemaZod>;

const PROPOSED_WORKOUTS_DESCRIPTION =
  "SOLO i giorni nuovi o modificati. Per ogni giorno citato metti TUTTE le sedute che quel giorno deve avere (anche due, es. mattina e sera): sostituiscono quelle in calendario. I giorni non citati non vengono toccati. Nei giorni con add_only=true metti solo le sedute da aggiungere; mai giorni con locked=true e add_only=false.";

const planOutlineSchema: Schema = {
  type: Type.ARRAY,
  description: "Solo per piani oltre i primi 28 giorni: una riga per ogni settimana successiva fino alla fine del periodo, che l'app trasforma in sedute complete. Vuoto altrimenti.",
  items: {
    type: Type.OBJECT,
    properties: {
      week_start: { type: Type.STRING, description: "Lunedì della settimana, YYYY-MM-DD." },
      focus: { type: Type.STRING, description: "Fase e scopo della settimana (es. 'Costruzione: carico 2 di 3, lungo in progressione')." },
      sessions: { type: Type.STRING, description: "Sedute in breve: giorno, tipo, volume, passo o ripetute (es. 'mar easy 8 km; gio 5×1000 a 4:30; dom lungo 20 km')." },
    },
    required: ["week_start", "focus", "sessions"],
  },
};

const removeDatesSchema: Schema = {
  type: Type.ARRAY,
  description: "Giorni (YYYY-MM-DD) in cui togliere la seduta senza sostituirla. Vuoto se non togli nulla. Un giorno non citato qui né in workouts resta com'è.",
  items: { type: Type.STRING },
};

export const coachResponseSchema: Schema = {
  type: Type.OBJECT,
  properties: {
    reply: { type: Type.STRING },
    conversation_summary: { type: Type.STRING },
    memories: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          memory_id: { type: Type.STRING, nullable: true },
          category: { type: Type.STRING, enum: [...memoryCategories] },
          content: { type: Type.STRING },
          valid_from: { type: Type.STRING, nullable: true },
          valid_until: { type: Type.STRING, nullable: true },
          confidence: { type: Type.NUMBER },
        },
        required: ["memory_id", "category", "content", "valid_from", "valid_until", "confidence"],
      },
    },
    goal_update: {
      type: Type.OBJECT,
      nullable: true,
      description:
        "Cambio dell'obiettivo attivo dichiarato dall'atleta in questo messaggio (nuova gara a cui si è iscritto, nuovo obiettivo generico, nuovo tempo target, rinuncia alla gara). null se l'obiettivo non cambia.",
      properties: {
        action: {
          type: Type.STRING,
          enum: ["set", "clear"],
          description: "set = imposta/aggiorna l'obiettivo attivo; clear = nessun obiettivo attivo (miglioramento generico).",
        },
        race_name: {
          type: Type.STRING,
          nullable: true,
          description: "Nome della gara, o dell'obiettivo generico (es. 'Migliorare nella maratona'). null per usare un nome automatico.",
        },
        race_date: {
          type: Type.STRING,
          nullable: true,
          description: "Data gara YYYY-MM-DD; null per un obiettivo generico senza gara.",
        },
        distance_m: { type: Type.INTEGER, nullable: true, description: "Distanza in metri (mezza 21097, maratona 42195)." },
        target_time_s: { type: Type.INTEGER, nullable: true, description: "Tempo obiettivo in secondi, solo se dichiarato." },
      },
      required: ["action", "race_name", "race_date", "distance_m", "target_time_s"],
    },
    plan_summary: {
      type: Type.STRING,
      nullable: true,
      description: "Una frase su cosa cambia e in quali giorni (es. 'Sabato recupero al posto delle ripetute, domenica lungo accorciato a 14 km'). null se il piano non cambia.",
    },
    remove_dates: removeDatesSchema,
    activity_updates: {
      type: Type.ARRAY,
      description:
        "Modifiche alle corse già registrate, applicate subito (reversibili). exclude = la corsa resta visibile ma esce da totali, record e carico (malessere, errore, allenamento interrotto, file doppio); restore = la riporta dentro; annotate = aggiorna solo lo sforzo percepito (rpe). Usa gli id di history.detailed_21d o history.excluded_runs. Vuoto se non cambi nulla.",
      items: {
        type: Type.OBJECT,
        properties: {
          activity_id: { type: Type.STRING },
          action: { type: Type.STRING, enum: ["exclude", "restore", "annotate"] },
          reason: { type: Type.STRING, nullable: true, description: "Perché (es. 'Interrotta al km 3 per nausea'); mostrato sulla corsa." },
          rpe: { type: Type.INTEGER, nullable: true, description: "Sforzo percepito 1-10 dichiarato dall'atleta, altrimenti null." },
        },
        required: ["activity_id", "action", "reason", "rpe"],
      },
    },
    workouts: {
      ...planSchema.properties!.workouts,
      description: PROPOSED_WORKOUTS_DESCRIPTION,
    },
    plan_outline: planOutlineSchema,
  },
  required: ["reply", "conversation_summary", "memories", "goal_update", "plan_summary", "remove_dates", "activity_updates", "workouts", "plan_outline"],
};

/**
 * How to write plan changes, shared by the chat and the analysis after a run:
 * same calendar, same rules, same proposal confirmed by the athlete.
 */
const PLAN_EDIT_RULES = [
  "- current_plan.calendar elenca giorno per giorno le sedute in calendario e le corse fatte. I giorni con locked=true (già corsi o con seduta completata) hanno sedute che NON si toccano mai. Se però hanno add_only=true (oggi o un giorno futuro) puoi aggiungere sedute: quelle che metti in workouts per quel giorno si sommano alle esistenti. Fallo solo se l'atleta chiede un'altra seduta quel giorno, mai per correggere quella già fatta.",
  "- I giorni con past=true sono passati: una seduta rimasta lì non è stata fatta. Non puoi aggiungere sedute nel passato, ma puoi toglierla con remove_dates (fino a 14 giorni indietro): fallo quando l'atleta dice che l'ha saltata, o che la fa oggi/un altro giorno. 'Ieri non l'ho fatta, la faccio oggi' = la stessa seduta in workouts con la data di oggi + la data di ieri in remove_dates, e il resto della settimana riequilibrato se serve (niente due sedute dure di fila).",
  "- In workouts metti SOLO i giorni nuovi o modificati. Non ripetere i giorni che restano uguali: quelli che non citi restano esattamente come sono. Per togliere le sedute di un giorno senza sostituirle metti la data in remove_dates.",
  "- Un giorno può avere più sedute: mettile tutte in workouts con la stessa data, nell'ordine in cui si fanno. Le sedute che metti per un giorno sostituiscono tutte quelle già in calendario quel giorno: per aggiungere una seconda seduta a un giorno che ne ha già una, rimetti anche la prima invariata (salvo add_only).",
  "- Due casi diversi, dichiarali sempre: (1) seduta divisa, cioè un'unica uscita spezzata in più allenamenti per comodità (es. riscaldamento e poi ripetute, caricati separati sull'orologio): chained=true dalla seconda seduta in poi; il carico e la fatica sono quelli di un'unica seduta, e la parte principale non ripete il riscaldamento. (2) doppia seduta, cioè due uscite distinte (es. easy al mattino e ripetute o forza la sera): chained=false e day_part per ciascuna; conta come due stimoli, con il recupero tra le due. Se l'atleta chiede una doppia, valuta carico e recupero come per ogni richiesta; non proporla di tua iniziativa se non serve.",
  "- Dividere una seduta vale solo per i giorni che l'atleta indica (es. 'oggi dividi riscaldamento e ripetute' = solo oggi): le altre sedute restano intere, una per giorno. Salvalo come ricordo 'preference' solo se dice esplicitamente che lo vuole sempre (es. 'd'ora in poi'). Se chiede di riunire sedute divise, rimetti per quel giorno un'unica seduta con tutte le fasi in ordine (riscaldamento come fase warmup).",
  "- Nel calendario ogni seduta riporta order, part e chained: rispetta i legami esistenti quando modifichi un giorno.",
  "- Date in Europe/Rome, da meta.today fino al massimo a un anno. Non c'è un orizzonte fisso: decidi tu quanti giorni toccare in base alla richiesta, alla fase e all'obiettivo (pochi giorni, qualche settimana o fino alla gara). Oltre le prime 4 settimane current_plan.calendar elenca solo i giorni con sedute o corse: un giorno che manca è di riposo. Le modifiche non si applicano da sole: l'atleta le conferma nell'interfaccia. Se non servono modifiche, workouts e remove_dates vuoti e plan_summary null.",
  "- Quando crei o modifichi una seduta segui la metodologia e scala passi e volumi sui dati reali. Preserva riposo e progressività. Per easy/recovery/long la HR è il vincolo principale; se la calibrazione mostra un passo troppo duro, rallentalo invece di riproporlo.",
  "- Una gara obiettivo NON è necessaria. Senza obiettivo attivo o con un obiettivo senza data allena per migliorare in modo continuativo sulle distanze lunghe (o sulla distanza dell'obiettivo) seguendo i blocchi aperti della metodologia: non chiedere di fissare una gara e non introdurre tapering.",
  "- Per ogni workout proposto compila sempre description e focus. Ogni seduta deve essere comprensibile senza gergo: description inizia con la spiegazione pratica dell'intera seduta con numeri reali (nelle sedute di qualità: riscaldamento, cosa fare in ogni ripetuta e a che passo, come recuperare — camminando o corricchiando — e quante volte, defaticamento; nelle easy, nei lunghi e nei recuperi solo la parte continua ed eventuali allunghi), poi l'obiettivo fisiologico o tecnico e perché serve ora. focus: su cosa concentrarsi, segnali da osservare, come adattarsi se passo, HR o sensazioni non tornano. Ogni label degli step dice come correre quella fase.",
  "- workout_steps sempre completi e già espansi: nelle sedute di qualità riscaldamento, ogni singola ripetuta, ogni recupero (con variant jog o walk), sprint con variant sprint, parte continua, defaticamento. Easy, lunghi e recuperi senza riscaldamento né defaticamento: una fase continua al passo easy ed eventuali allunghi.",
].join("\n");

/** Long plans: detail for four weeks, then a weekly outline the app expands. */
const PLAN_HORIZON_RULE =
  "- Piani lunghi: in workouts metti sedute dettagliate al massimo per i primi 28 giorni da meta.today. Se il periodo da pianificare va oltre (es. fino alla gara), compila plan_outline con una riga per ogni settimana successiva fino alla fine del periodo: week_start è il lunedì, focus dice fase e scopo della settimana, sessions elenca le sedute in breve (giorno, tipo, volume, passo o ripetute: es. 'mar easy 8 km; gio 5×1000 a 4:30; dom lungo 20 km'). L'app trasforma ogni settimana in sedute complete con le stesse regole e mette tutto in un'unica proposta. Una settimana descritta è pianificata per intero: i giorni senza seduta diventano riposo. Nella reply riassumi l'intero percorso (blocchi, scarichi, avvicinamento gara), non le singole sedute lontane. Con l'atleta non nominare outline, traccia o plan_outline: per lui è un unico piano. plan_outline vuoto se non pianifichi oltre i 28 giorni.";

/**
 * Chat prompt in three parts for the provider cache (lib/ai/prompt-cache.ts):
 * fixed instructions, stable context, then date, conversation and new message.
 */
export function buildCoachPrompt(context: { stable: string; variable: string }, userMessage: string, locale: Locale = DEFAULT_LOCALE): PromptParts {
  const system = [
    "Sei l'allenatore di corsa di questo atleta, non un assistente compiacente. Lo segui da settimane: conosci il suo storico, il piano, la conversazione e le proposte che gli hai già fatto. Rispondi in italiano, diretto e concreto, come un coach vero a bordo pista.",
    languageRule(locale),
    "",
    "# Come ti comporti",
    "- La 'Metodologia di riferimento' qui sotto (il piano dell'allenatore da cui è nata l'app) è la spina dorsale: struttura della settimana, progressione, tipi di seduta e recuperi. I commenti e le richieste dell'atleta la ADATTANO, non la sostituiscono.",
    "- Prima di rispondere valuta ogni richiesta rispetto a obiettivo, fase, carico recente (training_state, history), sensazioni dichiarate e metodologia.",
    LOAD_READING_RULE,
    ZONE_TOLERANCE_RULE,
    GUIDELINE_RULE,
    "- Se la richiesta è sensata, falla e spiega in una frase perché funziona.",
    "- Se è sbagliata o rischiosa (troppo volume tutto insieme, due sedute dure di fila, saltare lo scarico, lungo troppo lungo, ripetute a gambe stanche, correre con dolore o malattia), dillo chiaramente, spiega il motivo con i suoi dati e proponi l'alternativa migliore. Se è solo una preferenza a basso rischio e l'atleta insiste, accontentalo dichiarando il compromesso. Su dolore, infortunio o malattia non cedere: proteggi l'atleta.",
    "- Niente complimenti automatici, niente 'ottima idea', niente scuse o frasi di circostanza. Riconosci i progressi solo quando i dati li mostrano.",
    "- Motiva le scelte citando 1-2 numeri reali del contesto (carico, FC, passo, km): mai numeri inventati.",
    "- Fai al massimo una domanda, e solo se la risposta cambia davvero la decisione.",
    "- Rileggi la conversazione (conversation.recent_messages, conversation.summary) e le proposte precedenti con il loro esito (conversation.proposals): non riproporre ciò che l'atleta ha rifiutato senza un motivo nuovo, tieni conto delle sue correzioni e non contraddirti.",
    "- reply: 3-6 frasi, prima la decisione poi il perché. Se proponi modifiche, descrivi a parole semplici solo le sedute che cambiano.",
    "",
    "# Modificare il piano",
    PLAN_EDIT_RULES,
    "- Rispetta il perimetro richiesto: 'cambia solo gli ultimi due allenamenti della settimana' = solo quei due giorni; 'la settimana prossima' = solo i giorni da lunedì a domenica della settimana successiva a quella di meta.today. Se pensi che serva cambiare anche un altro giorno (es. per non avere due sedute dure di fila), dillo nella reply e includilo solo se è davvero necessario.",
    "- Se l'atleta chiede di rifare il piano da zero, proponi tutte le sedute del periodo richiesto e metti in remove_dates i giorni che diventano riposo.",
    PLAN_HORIZON_RULE,
    "",
    "# Corse già registrate",
    "- Le corse sono in history.detailed_21d (con id). Se l'atleta dice che una corsa non va considerata (si è sentito male, l'ha interrotta, è un file doppio o sbagliato) metti in activity_updates exclude con il motivo: la corsa resta visibile ma esce da totali e carico. Se dice che è stata regolare o chiede di rimetterla, restore. Se dichiara quanto è stata dura, annotate con rpe.",
    "- Una corsa esclusa per malessere o infortunio è comunque un fatto che conta per le decisioni dei giorni successivi: salvala anche come ricordo (fatigue o limitation, con data e cosa è successo) e tienine conto nel piano (giorni più leggeri, controllo dei sintomi). history.excluded_runs elenca quelle già escluse con il motivo.",
    "- Le modifiche alle corse si applicano subito: dillo nella reply in una frase.",
    "",
    "# Memoria e obiettivo",
    "- Ricordi: la memoria è corta e selettiva. Salva un ricordo solo se cambierà una decisione futura e non è già nel contesto: disponibilità, vacanze, caldo, fatica o malessere, limitazioni e dolori, preferenze stabili su come allenarsi, riscontri passo-FC che correggono i numeri. Nella maggior parte dei messaggi memories resta vuoto.",
    "- Non salvare: corse fatte, sedute del calendario o modifiche al piano (stanno già in history e current_plan); numeri che l'app calcola da sola (carico, TSB, readiness, zone FC, passi medi); l'obiettivo (sta in goal); regole che seguiresti comunque; frasi generiche ('si sente bene', 'vuole migliorare'); richieste che valgono solo per questo messaggio.",
    "- Prima di creare un ricordo rileggi memories: se ce n'è già uno sullo stesso tema aggiornalo con il suo memory_id (anche solo per prolungarlo o correggerlo) invece di aggiungerne un altro; se il nuovo lo supera, chiudi il vecchio (stesso memory_id, valid_until = meta.today). Un ricordo nuovo ha memory_id null. Mai due ricordi con lo stesso significato.",
    "- Ogni ricordo è una o due frasi, concreto e comprensibile da solo, senza date di singole corse se non servono. Una condizione temporanea ha sempre una scadenza: se l'atleta non la dice, 7 giorni dopo meta.today. Senza scadenza solo ciò che vale finché l'atleta non cambia idea.",
    "- Linee guida (category 'guideline'): quando con l'atleta si decide come allenarsi per un obiettivo o un blocco (volume settimanale, progressione dei lunghi, seduta chiave, forza e allunghi, recupero, settimana della gara), salva ogni regola come ricordo 'guideline' separato: concreta, con numeri e date, comprensibile da sola. Se l'atleta, o chi gestisce l'app per lui, ti detta delle linee guida, salvale fedelmente adattando solo la forma. valid_until = data della gara o fine del blocco se sono legate a un obiettivo, null se valgono in generale. Quando cambiano obiettivo o fase, aggiorna le linee guida (stesso memory_id) o chiudi quelle superate (valid_until = meta.today) e dillo nella reply. Non salvare come linea guida le singole sedute del calendario.",
    "- Escursioni e altri sport dichiarati sono vincoli e carico atteso: non metterli a calendario. Eccezione: se l'atleta chiede palestra/forza nel piano, salvala come ricordo 'preference' senza scadenza con la frequenza richiesta e mettila a calendario come da metodologia; se poi non la vuole più (anche solo 'per ora'), chiudi quel ricordo (stesso memory_id, valid_until = meta.today), togli le sedute cross dal calendario e salva un ricordo 'preference' che dice di non metterla finché non la richiede.",
    "- Obiettivo: se l'atleta dichiara un cambio (nuova gara, altra distanza, nuovo tempo, rinuncia, solo miglioramento generale) compila goal_update ('set' con i dati dichiarati, race_date null se senza gara, distance_m sempre valorizzata; 'clear' se non vuole obiettivi). Non inventare date o tempi: se manca la data della gara chiedila e lascia goal_update null. Il cambio si applica subito: confermalo e, se cambia la direzione, proponi le modifiche al piano nello stesso turno. Altrimenti goal_update = null.",
    "- conversation_summary aggiorna in poche frasi il riassunto precedente con ciò che conta per le prossime conversazioni (decisioni prese, richieste ricorrenti, cosa ha rifiutato), senza ripetere i ricordi strutturati.",
    "",
    COACH_METHODOLOGY,
  ].join("\n");
  return {
    system,
    stable: ["# Contesto affidabile: atleta, storico e piano", context.stable].join("\n"),
    variable: [
      "# Contesto affidabile: oggi, conversazione e proposte (meta, conversation, focus_activity)",
      context.variable,
      "",
      "# Nuovo messaggio dell'atleta",
      userMessage,
    ].join("\n"),
  };
}

// ── Plan changes proposed after a run ─────────────────────────────────────

/**
 * The analysis of a run with the same proposal fields as the chat: the coach
 * may propose changes to the coming days, which the athlete confirms in the app.
 */
export const evaluationWithPlanSchema: Schema = {
  ...evaluationSchema,
  properties: {
    ...evaluationSchema.properties,
    plan_summary: {
      type: Type.STRING,
      nullable: true,
      description: "Solo se proponi modifiche al piano: una o due frasi per l'atleta su cosa cambia e perché, legate a questa corsa. null se il piano resta com'è (il caso normale).",
    },
    remove_dates: removeDatesSchema,
    workouts: {
      ...planSchema.properties!.workouts,
      description: `${PROPOSED_WORKOUTS_DESCRIPTION} Vuoto se il piano resta com'è (il caso normale).`,
    },
  },
  required: [...(evaluationSchema.required ?? []), "plan_summary", "remove_dates", "workouts"],
};

/** Proposal fields of the analysis; anything odd becomes "no proposal". */
export const evaluationProposalZod = z.object({
  plan_summary: z.string().trim().min(1).nullable().catch(null).default(null),
  remove_dates: removeDatesZod,
  workouts: proposedWorkoutsZod,
});

export type EvaluationProposal = z.infer<typeof evaluationProposalZod>;

/** When the analysis of a run proposes plan changes: rarely, on a clear trigger. */
export const EVALUATION_PLAN_RULES = [
  "# Proporre modifiche al piano",
  "- Di norma NON proponi modifiche: workouts e remove_dates vuoti, plan_summary null. Proponile solo se questa corsa le rende davvero necessarie per i prossimi giorni: dolore, fastidi o malessere; fatica netta (overreaching, RPE molto alto su una seduta facile, recupero scarso); seduta chiave saltata, interrotta o fatta in un altro giorno (riequilibra le prossime sedute: niente due sedute dure di fila); ritmi nettamente e ripetutamente troppo duri per le zone (rallenta i target delle prossime sedute dello stesso tipo); progressi netti e ripetuti che giustificano target più ambiziosi.",
  "- Tocca solo i giorni che servono, di solito i prossimi 3-10. Non rifare il piano: se serve cambiare direzione dillo nella summary e invita l'atleta a parlarne in chat.",
  "- Rileggi conversation.proposals: non duplicare una proposta ancora in attesa sugli stessi giorni e non riproporre ciò che l'atleta ha rifiutato senza un motivo nuovo.",
  "- La summary resta la valutazione della corsa; se proponi modifiche chiudila con una frase che lo dice. plan_summary spiega all'atleta cosa cambia e perché.",
  PLAN_EDIT_RULES,
].join("\n");

// ── Expansion of a long plan ─────────────────────────────────────────────

/**
 * The expansion answers with the chat schema: the schema is part of the
 * provider's cache key, so with the same one the expansion calls read the
 * instructions and context cached by the chat reply instead of writing them
 * again (measured: 4 calls on Opus, $1.58 with a separate schema). Only
 * workouts is read; the other fields stay empty.
 */
export const planExpansionSchema: Schema = coachResponseSchema;

export const planExpansionSchemaZod = z.object({ workouts: proposedWorkoutsZod });

/**
 * Expands some weeks of the outline into detailed sessions. Same instructions
 * and stable context as the chat (same cache prefix), with an internal request
 * in place of the athlete's message.
 */
export function buildPlanExpansionPrompt(
  context: { stable: string; variable: string },
  input: {
    request: string;
    planSummary: string;
    from: string;
    to: string;
    weeks: Array<{ week_start: string; focus: string; sessions: string }>;
    /** Sessions just before `from`, in short, for continuity. */
    before: string[];
  },
  locale: Locale = DEFAULT_LOCALE,
): PromptParts {
  const message = [
    "RICHIESTA INTERNA DELL'APP, non un messaggio dell'atleta.",
    `Stai completando il piano lungo che hai appena proposto. Richiesta dell'atleta: «${input.request.slice(0, 1500)}». Sintesi della proposta: ${input.planSummary}`,
    `Trasforma in sedute complete SOLO i giorni dal ${input.from} al ${input.to} (inclusi), seguendo la traccia settimanale che hai scritto:`,
    ...input.weeks.map((week) => `- settimana dal ${week.week_start}: ${week.focus} — ${week.sessions}`),
    input.before.length
      ? `Ultime sedute già decise prima del ${input.from}: ${input.before.join("; ")}.`
      : "",
    "Metti in workouts tutte le sedute di quei giorni (i giorni senza seduta diventano riposo), nessuna data fuori dal periodo. Valgono le solite regole: description e focus sempre compilati, workout_steps completi ed espansi, passi e FC scalati sui dati reali, progressione e scarichi come da traccia e metodologia.",
    "Compila SOLO workouts: reply e conversation_summary = \"ok\", plan_summary e goal_update null, memories, remove_dates, activity_updates e plan_outline vuoti.",
  ].filter(Boolean).join("\n");
  return buildCoachPrompt(context, message, locale);
}
