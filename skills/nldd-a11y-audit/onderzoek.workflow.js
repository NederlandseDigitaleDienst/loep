export const meta = {
  name: 'onderzoek-met-instrumenten',
  description: 'Rondgangen, beoordelaars, verifieerders en de afmaakronde van één run, tot de toolbox meldt dat alles klaar is',
  phases: [
    { title: 'Stand', detail: 'taken aanmaken en opvragen wat er nog te doen is' },
    { title: 'Rondgangen', detail: 'één agent per paginatype' },
    { title: 'Beoordelen', detail: 'één agent per criterium' },
    { title: 'Verifiëren', detail: 'één agent per criterium' },
    { title: 'Afmaken', detail: 'één agent per criterium dat open bleef door het onderzoek zelf; geen als er geen is' },
  ],
}

// args: { cli: absolute path of toolbox/src/cli.ts, run: absolute path of the run, atOnce?: agents at the same time, neverOpen?: hosts no agent may open, models?: model per role, for example { walks: 'sonnet' }, sendingAccepted?: true when the person said to go on with what is left of the budget for sending }
const { cli, run, atOnce, neverOpen, models, sendingAccepted } = args
// Every agent holds a session, and the session process of a run allows 4 at the same time unless it was
// started with --max-sessions. One of those is the session of whoever leads the audit, so 3 are left.
// More agents need a process that was started with a higher limit: pass that limit minus one.
const AT_ONCE = atOnce || 3
// Four phases of at most three rounds each (two attempts and the round that skips), a round per phase for agents that
// stopped with an error and get their task again, and the round that finds everything done.
const MAX_ROUNDS = 20
const MAX_ATTEMPTS = 2
// This many agents in a row that stop with an error, or every agent of a round, is a failure of the model and not of
// the agents: the workflow pauses instead of skipping. A start after the pause goes on from the run.
const FAILS_IN_A_ROW = 3
const PAUSED_NL = 'storing van het model, run gepauzeerd; start de werkstroom opnieuw om verder te gaan'
// The site does not answer (`pending` says siteOutage, or an agent heard it from its session): the workflow pauses as well,
// and an agent that stopped for it counts no attempt.
const SITE_PAUSED_NL = 'storing van de site, run gepauzeerd; start de werkstroom opnieuw als de site weer antwoordt (pending zegt het)'
// A firewall refuses the run with 401 or 403 (`pending` says siteRefusal): every agent that would start now is refused
// anyway, so the workflow waits until the site allows again.
const REFUSED_PAUSED_NL = 'de site weigert deze run, run gepauzeerd; start de werkstroom opnieuw als de site weer toelaat (pending zegt het)'
// The site answered 429 and is not asked anything until its pause is over (`pending` says sitePause): every agent that
// would start now is refused anyway, so the workflow waits too.
const TRAFFIC_PAUSED_NL = 'de site vroeg om minder verkeer, run gepauzeerd; start de werkstroom opnieuw als de pauze over is (pending zegt het)'
// `tasks` refuses while the sweep of the round is not complete: every judgment would lapse as soon as it writes (#765).
const SWEEP_PAUSED_NL = 'de veegronde van deze ronde is nog niet af, run gepauzeerd; draai sweep af en start de werkstroom opnieuw'
// The budget for sending is about to run out: only a person can raise it, and what is sent after it is gone stays open.
const SENDING_PAUSED_NL = 'budget voor versturen bijna op, run gepauzeerd; vraag de gebruiker of het omhoog mag, leg dat vast met writes --max-writes en start de werkstroom opnieuw, of start opnieuw met sendingAccepted: true'
// An agent that could not see a screenshot wrote so in its answer (`pending` says imagesNotSeen), or answered so: every agent
// that starts now on the same model would fail the same way, and only a person can choose another model (#800).
const IMAGES_PAUSED_NL = 'een agent kon de afbeeldingen niet zien, run gepauzeerd; zet een model in dat afbeeldingen ziet en start de werkstroom opnieuw (pending zegt wat er nog moet)'
// The login session of the run ran out (`pending` says loginExpired, or an agent heard it from its session): every agent that
// starts now is sent to the login screen, and only a person can log in again. loep never does that itself.
const LOGIN_PAUSED_NL = `de inlogsessie is verlopen, run gepauzeerd; laat een mens opnieuw inloggen met loep audit login --run ${run} en start de werkstroom daarna opnieuw (pending zegt of de sessie weer geldt)`
// Only the answer the prompt asks for counts, or the message of loep that starts with it: a report that says there was
// "geen storing van de site" is a report, and no outage. A refusal is recognised by its own words, also mid-round.
const SITE_DOWN = /^\W*storing van de site(?::|\W*$)/i
const SITE_REFUSED = /^\W*de site weigert deze run(?::|\W*$)/i
// Agents report a login that ran out in words of their own or in those of loep, which name the site, and loep checks each of them:
// so the words count anywhere in the answer, also in a finding about sessions: that costs one check, and a report that is missed costs attempts.
const LOGIN_EXPIRED = /inlogsessie(?:\s+(?:voor|van|op)\s+\W?https?:\/\/\S+)?[^.:;\n]{0,80}\bverlopen|\bverlopen inlogsessie/i
const IMAGES_UNSEEN = /^\W*kan geen afbeeldingen zien\W*$/i
// Every place for a session was taken, so the agent did nothing (#972). Only these words alone: it is a failure and no attempt.
const NO_PLACE = /^\W*geen plaats voor een sessie\W*$/i
// The stand is an agent, and it may fill a field that `pending` left out, with "niet van toepassing" or "geen" (#710).
// A field counts only in the words `pending` itself uses for it; a test holds these to the toolbox.
// A quote or a capital the stand puts around those words still counts: a warning missed is worse than a pause too many.
const FROM_PENDING = {
  siteOutage: /^\W*storing van de site: /i,
  siteRefusal: /^\W*de site weigert deze run: /i,
  siteGivenUp: /^\W*de site weigert deze run: .*loep heeft na \d+ pauzes opgegeven/i,
  sitePause: /^\W*de site vroeg om minder verkeer: /i,
  loginExpired: /^\W*de inlogsessie is verlopen: /i,
  sendingLow: /^\W*nog \d+ van \d+ verzendingen naar /i,
  voiceover: /^\W*LET OP: de virtuele Mac met VoiceOver /i,
  sweepIncomplete: /^\W*de veegronde van deze ronde is nog niet af: /i,
  imagesNotSeen: /^\W*een agent kon de afbeeldingen niet zien: /i,
}
/** The message `tasks` and `pending` use while the sweep of the round is not complete (#765). */
const SWEEP_SAID = /de veegronde van deze ronde is nog niet af: /i
const sweepSaid = (text) => typeof text === 'string' && SWEEP_SAID.test(text)
const fromPending = (state, field) => (typeof state[field] === 'string' && FROM_PENDING[field].test(state[field].trim()) ? state[field].trim() : null)
const CRITERION = /^\d+\.\d+\.\d+$/
// Sites that no agent of this run may open, for example a set that is held back for a final test. Empty when the caller gives none.
const NEVER_OPEN =
  Array.isArray(neverOpen) && neverOpen.length > 0
    ? `Open of bevraag nooit, op geen enkele manier, een van deze sites: ${neverOpen.join(', ')}. Je werkt alleen op de site uit je opdracht.`
    : 'Je werkt alleen op de site uit je opdracht.'

// The model of each role. A role without a choice sets no model, so its agents run on the model of the run.
// No role has a default of its own: a run works with the model the person wrote down, and nothing else (#787).
const ROLES = ['stand', 'walks', 'judges', 'verifiers', 'finishers']
const KNOWN_MODELS = ['opus', 'sonnet', 'haiku']
function chooseModels(given) {
  if (given === undefined || given === null) return {}
  if (typeof given !== 'object' || Array.isArray(given)) throw new Error(`models moet een object zijn, bijvoorbeeld { "walks": "sonnet" }, niet ${JSON.stringify(given)}`)
  const chosen = {}
  for (const [role, model] of Object.entries(given)) {
    if (!ROLES.includes(role)) throw new Error(`models: onbekende rol "${role}"; kies uit ${ROLES.join(', ')}`)
    if (!KNOWN_MODELS.includes(model)) throw new Error(`models: onbekend model ${JSON.stringify(model)} voor "${role}"; kies uit ${KNOWN_MODELS.join(', ')}`)
    chosen[role] = model
  }
  return chosen
}
const MODEL = chooseModels(models)
const withModel = (role, options) => (MODEL[role] ? { ...options, model: MODEL[role] } : options)

// What `pending --brief` gives per open task: its id (a page type or a criterion) and how often an agent came back from it without a result that holds.
const ITEM = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    attempts: { type: 'integer' },
    stalled: { type: 'integer', description: 'sessies die werk deden maar zonder oordeel stopten, en die na een paar daarvan als poging tellen' },
  },
  required: ['id', 'attempts'],
}
const PENDING = {
  type: 'object',
  properties: {
    phase: { type: 'string', description: 'walks, judges, verifiers, finishers, done of error' },
    walks: { type: 'array', items: ITEM },
    judges: { type: 'array', items: ITEM },
    verifiers: { type: 'array', items: ITEM },
    finishers: { type: 'array', items: ITEM },
    siteOutage: { type: 'string', description: 'alleen als de site een storing heeft' },
    siteRefusal: { type: 'string', description: 'alleen als de site de run weigert met een firewall of botfilter' },
    siteGivenUp: { type: 'string', description: 'alleen als loep de site na de pauzes heeft opgegeven en de run daar niet verder kan' },
    sitePause: { type: 'string', description: 'alleen als de site om minder verkeer vroeg en de pauze nog loopt' },
    loginExpired: { type: 'string', description: 'alleen als de inlogsessie van de run is verlopen' },
    sendingLow: { type: 'string', description: 'alleen als het budget voor versturen bijna op is' },
    voiceover: { type: 'string', description: 'alleen als de virtuele Mac met VoiceOver is ingericht maar niet voorleest' },
    sweepIncomplete: { type: 'string', description: 'alleen als de veegronde van deze ronde nog niet af is' },
    imagesNotSeen: { type: 'string', description: 'alleen als een agent schreef dat hij de afbeeldingen niet kon zien' },
    again: { type: 'array', items: { type: 'string' }, description: 'alleen bij done: criteria die een nieuwe afmaakronde kunnen krijgen, na een storing van de site of omdat een andere afmaakronde er iets aan doorgaf' },
    note: { type: 'string' },
  },
  required: ['phase', 'walks', 'judges', 'verifiers', 'finishers'],
}

function shell(commands, round) {
  const numbered = commands.map((command, index) => `${index + 1}. ${command}`).join('\n')
  return tryAgent(
    `Voer in een shell precies deze commando's uit, elk één keer, na elkaar, en doe verder niets. Lees geen bestanden en wijzig niets. ${NEVER_OPEN}\n${numbered}\nHet laatste commando drukt één JSON-object af met de sleutels phase, walks, judges, verifiers en finishers, en soms siteOutage, siteRefusal, siteGivenUp, sitePause, loginExpired, sendingLow, sweepIncomplete, imagesNotSeen of again. Geef dat object ongewijzigd terug als je antwoord. Mislukt een commando, geef dan phase "error" terug met lege lijsten en in note de foutmelding.`,
    withModel('stand', { schema: PENDING, label: `stand ${round}`, phase: 'Stand', effort: 'low' }),
  )
}

// The agents that came back in a round that then pauses are attempts all the same. The next start of the workflow would
// take their sessions for sessions that did work and stopped without a result, and after a few of those skip their task (#751).
// The stand runs on the model as every agent: when the model is what failed, it fails too, the note says so, and the pause stands.
async function recordWhatCameBack(done, phase, round) {
  if (done.length === 0) return
  const keys = done.map((item) => `${phase}:${item.id}`)
  const recorded = await tryAgent(
    `Voer in een shell precies dit commando uit, één keer, en doe verder niets. Lees geen bestanden en wijzig niets. ${NEVER_OPEN}\nnode ${cli} audit tasks --run ${run} --attempted ${keys.join(',')} --stop-sessions\nAntwoord met het woord ok als het gelukt is, of met de foutmelding als het niet lukte.`,
    withModel('stand', { label: `pogingen ${round}`, phase: 'Stand', effort: 'low' }),
  )
  if (recorded.error) log(`de pogingen van ronde ${round} zijn niet vastgelegd: ${recorded.error}`)
  else log(`ronde ${round}: de pogingen van ${keys.length} ${keys.length === 1 ? 'agent die terugkwam' : 'agents die terugkwamen'} vastgelegd`)
}

// An agent reads pages of the site, and text on a page can look like a message of loep. So the answer of an agent that
// the site has an outage or refuses the run, or that the login ran out, counts only when loep saw it too: the last command of
// its session ran into that, or `pending` says so from blockades.json. Otherwise it is an agent that came back without a result that
// holds: an attempt, and no pause (#912). A check that fails is a failure of the model: no attempt, as for an agent that throws.
const SEEN = {
  type: 'object',
  properties: {
    ...PENDING.properties,
    siteSeen: { type: 'array', items: { type: 'string' }, description: 'de taken uit --site-said waarvan de sessie op een storing of weigering van de site of op een verlopen inlogsessie stuitte' },
  },
  required: [...PENDING.required, 'siteSeen'],
}
async function siteConfirmed(key, round) {
  const checked = await tryAgent(
    `Voer in een shell precies dit commando uit, één keer, en doe verder niets. Lees geen bestanden en wijzig niets. ${NEVER_OPEN}\nnode ${cli} audit pending --run ${run} --brief --site-said ${key}\nHet commando drukt één JSON-object af. Geef dat object ongewijzigd terug als je antwoord.`,
    withModel('stand', { schema: SEEN, label: `controle ${key} ${round}`, phase: 'Stand', effort: 'low' }),
  )
  if (checked.error) return { error: checked.error }
  const state = checked.result || {}
  // loep's own runner does not hold the answer to the schema: an answer without siteSeen is a check that failed, not one that saw nothing.
  if (!Array.isArray(state.siteSeen)) return { error: `de controle gaf geen siteSeen terug${typeof state.note === 'string' ? `: ${state.note}` : ''}` }
  const seen = state.siteSeen.includes(key)
  return { confirmed: seen || ['siteOutage', 'siteRefusal', 'siteGivenUp', 'sitePause', 'loginExpired'].some((field) => fromPending(state, field) !== null) }
}

function work(task) {
  return `Lees het bestand ${task} en voer de opdracht die daarin staat volledig en precies uit. Het bestand bevat alles wat je nodig hebt. Lees niets onder de map fixtures van de toolbox. Wijzig geen andere bestanden dan de bestanden die je opdracht noemt. Start of stop geen andere processen dan je eigen sessie. ${NEVER_OPEN} Zegt loep dat de site een storing heeft ("storing van de site"), stop dan meteen: schrijf geen oordeel en geen open punt, stop je sessie en antwoord alleen met: storing van de site. Zegt loep dat de site de run weigert ("de site weigert deze run"), stop dan meteen: schrijf geen oordeel en geen open punt, stop je sessie en antwoord alleen met: de site weigert deze run. Zegt loep dat de inlogsessie is verlopen ("de inlogsessie is verlopen"), stop dan meteen: log niet zelf in, schrijf geen oordeel en geen open punt, stop je sessie en antwoord alleen met: de inlogsessie is verlopen. Krijg je een afbeelding niet te zien, doe dan wat je opdracht daarvoor zegt en antwoord alleen met: kan geen afbeeldingen zien. Meld anders na afloop in hooguit drie regels de uitkomst die je hebt opgeschreven en of de controle is geslaagd, zonder de woorden storing van de site, de site weigert deze run of de inlogsessie is verlopen.`
}

// The task file of each phase follows from its id, as TASK_FILES in toolbox/src/commands/instrument-tasks.ts says; a test holds the two together.
const PHASES = {
  walks: { title: 'Rondgangen', task: (id) => `${run}/rondgang/${id}.md`, name: (id) => `--page-type ${id}` },
  judges: { title: 'Beoordelen', task: (id) => `${run}/tasks/${id}/beoordeel.md`, name: (id) => `--criterion ${id}` },
  verifiers: { title: 'Verifiëren', task: (id) => `${run}/tasks/${id}/verifieer.md`, name: (id) => `--criterion ${id} --round final` },
  // Only for a criterion that the evaluation itself left open after the verifiers; a run without one goes from verifiers to done.
  finishers: { title: 'Afmaken', task: (id) => `${run}/tasks/${id}/afmaak.md`, name: (id) => `--criterion ${id} --round finish` },
}

// An agent that throws, or comes back with nothing (the host gives null for an agent that died on an error of the
// model after its retries), did not attempt its task: a limit of the subscription, a failure of the service or an
// agent that was stopped is no agent that failed. It counts no attempt, and the next round has the task again.
// An agent that ran its context full or used up its turns did attempt it: under loep it comes back with an answer
// that says so ("geen resultaat: ..."), and counts as an attempt without a result (#915).
const failed = (result) => result === null || result === undefined
async function tryAgent(prompt, options) {
  try {
    const result = await agent(prompt, options)
    return failed(result) ? { error: 'geen antwoord van het model' } : { result }
  } catch (error) {
    return { error: error && error.message ? error.message : String(error) }
  }
}

// A pool: `limit` workers each take the next item as soon as their own is done. So `limit` agents run for
// as long as there is work, and never more: a slow agent holds up one place and not a whole group.
// After FAILS_IN_A_ROW errors in a row no worker takes a new item: the model is not there, and more agents would only fail too.
// An agent that answers that the site has an outage did not attempt its task either, and no worker takes a new item after it,
// but only when loep confirms it (#912); an answer loep did not see is an agent that came back.
async function pool(items, limit, start, confirm) {
  let next = 0
  let inARow = 0
  let stopped = false
  let siteDown = 0
  let siteRefused = 0
  let loggedOut = 0
  let blind = 0
  const done = []
  const errors = []
  const worker = async () => {
    while (next < items.length && !stopped && siteDown === 0 && siteRefused === 0 && loggedOut === 0 && blind === 0) {
      const item = items[next++]
      const outcome = await start(item)
      if (typeof outcome.result === 'string' && NO_PLACE.test(outcome.result)) outcome.error = `geen plaats voor een sessie voor ${item.id}; kijk met session list welke sessies nog open staan`
      if (outcome.error) {
        errors.push(outcome.error)
        log(`agent gestopt met een fout: ${outcome.error}`)
        if (++inARow >= FAILS_IN_A_ROW) stopped = true
        continue
      }
      // An agent that could not see the images: no next agent starts on the same model. It came back all the same; `tasks
      // --attempted` counts no attempt for a task whose answer says it could not see (#800).
      if (typeof outcome.result === 'string' && IMAGES_UNSEEN.test(outcome.result)) {
        blind++
        inARow = 0
        done.push(item)
        log(`agent kon de afbeeldingen niet zien: ${item.id}`)
        continue
      }
      const refused = typeof outcome.result === 'string' && SITE_REFUSED.test(outcome.result)
      const down = !refused && typeof outcome.result === 'string' && SITE_DOWN.test(outcome.result)
      const expired = !refused && !down && typeof outcome.result === 'string' && LOGIN_EXPIRED.test(outcome.result)
      const checked = refused || down || expired ? await confirm(item) : null
      if (checked && checked.error) {
        errors.push(checked.error)
        log(`de melding van ${item.id} over de site is niet nagegaan: ${checked.error}`)
        if (++inARow >= FAILS_IN_A_ROW) stopped = true
      } else if (checked && checked.confirmed && refused) {
        siteRefused++
        log(`agent gestopt door een weigering van de site: ${item.id}`)
      } else if (checked && checked.confirmed && expired) {
        loggedOut++
        log(`agent gestopt door een verlopen inlogsessie: ${item.id}`)
      } else if (checked && checked.confirmed) {
        siteDown++
        log(`agent gestopt door een storing van de site: ${item.id}`)
      } else {
        if (checked) log(`agent ${item.id} meldde ${expired ? 'een verlopen inlogsessie' : refused ? 'een weigering van de site' : 'een storing van de site'} die loep niet zag; dat telt als een poging zonder geldig resultaat`)
        inARow = 0
        done.push(item)
      }
    }
  }
  await parallel(Array.from({ length: Math.min(limit, items.length) }, () => worker))
  return { done, errors, siteDown, siteRefused, loggedOut, blind, outage: stopped || (items.length > 0 && done.length === 0 && siteDown === 0 && siteRefused === 0 && loggedOut === 0) }
}

const skipped = []
const history = []
let pendingSkips = []
let voiceover = null
let attempted = []
let last = null
let paused = null
let trafficPaused = false
let sweepPaused = false
let refusedPaused = false
let imagesPaused = false
let loginPaused = false
// The site refused the run so often that loep gave up on it: nothing is waited for, because waiting can no longer help.
let givenUp = null
let rounds = 0
// Criteria that get a new finishing round once the site answers again after an outage, or because another finishing round passed them something: once per start of the workflow.
let again = []
let askedAgain = false

for (let round = 1; round <= MAX_ROUNDS; round++) {
  rounds = round
  // Between two rounds no agent runs: a session that is still open is of an agent that is gone, also of one that stopped with an error (#972).
  const commands = [
    ...pendingSkips.map((entry) => `node ${cli} audit skip --run ${run} ${entry.name} --kind "geen geldig resultaat" --reason "${entry.reason}"`),
    `node ${cli} audit tasks --run ${run}${attempted.length > 0 ? ` --attempted ${attempted.join(',')}` : ''}${again.length > 0 ? ` --again ${again.join(',')}` : ''} --stop-sessions`,
    `node ${cli} audit pending --run ${run} --brief`,
  ]
  const asked = await shell(commands, round)
  if (asked.error) {
    // `tasks` refuses while the sweep of the round is not complete: the one command of the stand fails, and the run waits
    // for the sweep instead of for the model. The message is the one sweepIncompleteNl writes (#765).
    if (sweepSaid(asked.error)) {
      paused = `${SWEEP_PAUSED_NL} (stand ${round}: ${asked.error})`
      sweepPaused = true
      history.push({ round, phase: 'veegronde', note: asked.error })
      break
    }
    // Without the stand nothing is known about the run; skipping now would turn the failure into an outcome.
    paused = `${PAUSED_NL} (stand ${round}: ${asked.error})`
    history.push({ round, phase: 'storing', note: asked.error })
    break
  }
  pendingSkips = []
  attempted = []
  again = []
  const state = asked.result
  const siteOutage = fromPending(state, 'siteOutage')
  const siteRefusal = fromPending(state, 'siteRefusal')
  const siteGivenUp = fromPending(state, 'siteGivenUp')
  const sitePause = fromPending(state, 'sitePause')
  const loginExpired = fromPending(state, 'loginExpired')
  const sendingLow = fromPending(state, 'sendingLow')
  const voiceoverNow = fromPending(state, 'voiceover')
  const sweepNow = fromPending(state, 'sweepIncomplete')
  const imagesNow = fromPending(state, 'imagesNotSeen')
  const againNow = Array.isArray(state.again) ? state.again.filter((id) => typeof id === 'string' && CRITERION.test(id)) : []
  last = state.phase
  if (state.phase === 'error') {
    // A stand that follows its prompt reports a failing command as `error` with the message in `note`, not as an
    // exception. `tasks` refuses on an unfinished sweep, so that note pauses the run as well (#765).
    if (sweepSaid(state.note)) {
      paused = `${SWEEP_PAUSED_NL} (stand ${round}: ${state.note})`
      sweepPaused = true
      history.push({ round, phase: 'veegronde', note: state.note })
      break
    }
    log(`stand ${round}: fout ${state.note}`)
    history.push({ round, phase: 'error', note: state.note || null })
    break
  }
  // loep gave up on the site after every pause: no agent can get there, and waiting for it never ends,
  // so the run stops here and the gate says what was not measured.
  if (siteGivenUp) {
    givenUp = siteGivenUp
    last = 'geweigerd'
    history.push({ round, phase: 'de site weigert de run', note: siteGivenUp })
    log(`de run stopt hier: ${siteGivenUp}. Draai loep audit gate om te zien wat niet gemeten is.`)
    break
  }
  // A pause or an outage that still runs is no moment to ask for the finishing round that `again` offers, also when
  // the run is done (#749, review).
  if (sitePause) {
    paused = `${TRAFFIC_PAUSED_NL} (stand ${round}: ${sitePause})`
    trafficPaused = true
    history.push({ round, phase: 'pauze na een 429', note: sitePause })
    break
  }
  if (siteRefusal) {
    paused = `${REFUSED_PAUSED_NL} (stand ${round}: ${siteRefusal})`
    refusedPaused = true
    history.push({ round, phase: 'de site weigert de run', note: siteRefusal })
    break
  }
  if (siteOutage) {
    paused = `${SITE_PAUSED_NL} (stand ${round}: ${siteOutage})`
    history.push({ round, phase: 'storing van de site', note: siteOutage })
    break
  }
  if (loginExpired) {
    paused = `${LOGIN_PAUSED_NL} (stand ${round}: ${loginExpired})`
    loginPaused = true
    history.push({ round, phase: 'inlogsessie verlopen', note: loginExpired })
    break
  }
  if (sweepNow) {
    paused = `${SWEEP_PAUSED_NL} (stand ${round}: ${sweepNow})`
    sweepPaused = true
    history.push({ round, phase: 'veegronde', note: sweepNow })
    break
  }
  if (imagesNow) {
    paused = `${IMAGES_PAUSED_NL} (stand ${round}: ${imagesNow})`
    imagesPaused = true
    history.push({ round, phase: 'afbeeldingen niet gezien', note: imagesNow })
    break
  }
  if (state.phase === 'done' && againNow.length > 0 && !askedAgain) {
    askedAgain = true
    again = againNow
    log(`ronde ${round}: nieuwe afmaakronde voor ${again.join(', ')}`)
    history.push({ round, phase: 'done', again })
    continue
  }
  if (state.phase === 'done') {
    history.push({ round, phase: 'done' })
    break
  }
  // The virtual Mac is set up but VoiceOver does not read: the run goes on as without, and whoever leads hears it once (#565).
  if (voiceoverNow && voiceoverNow !== voiceover) {
    voiceover = voiceoverNow
    log(`ronde ${round}: ${voiceover}`)
    history.push({ round, phase: state.phase, note: voiceover })
  }
  if (sendingLow && !sendingAccepted) {
    paused = `${SENDING_PAUSED_NL} (stand ${round}: ${sendingLow})`
    history.push({ round, phase: 'budget voor versturen', note: sendingLow })
    break
  }
  const kind = PHASES[state.phase]
  if (!kind) {
    history.push({ round, phase: state.phase, note: 'onbekende fase' })
    break
  }
  // The attempts come from the run, so a workflow that starts again goes on where the last one stopped.
  // A task whose sessions did work and stopped without a verdict is given up on the same way, once the
  // toolbox counts those sessions as attempts (#751).
  const todo = []
  for (const item of state[state.phase] || []) {
    const counted = (item.attempts || 0) + (item.stalled || 0)
    if (counted >= MAX_ATTEMPTS) {
      pendingSkips.push({
        name: kind.name(item.id),
        reason: item.stalled
          ? `de agent leverde na ${counted} pogingen geen geldig resultaat; daarin ${item.stalled === 1 ? 'telt 1 sessie mee die werk deed maar zonder oordeel stopte' : `tellen ${item.stalled} sessies mee die werk deden maar zonder oordeel stopten`}`
          : `de agent leverde na ${MAX_ATTEMPTS} pogingen geen geldig resultaat`,
      })
      skipped.push(`${state.phase}:${item.id}`)
    } else todo.push(item)
  }
  log(`ronde ${round}: ${state.phase}, ${todo.length} taken, ${pendingSkips.length} overgeslagen`)
  history.push({ round, phase: state.phase, tasks: todo.length, skippedNow: pendingSkips.length })
  const ran = await pool(
    todo,
    AT_ONCE,
    (item) => tryAgent(work(kind.task(item.id)), withModel(state.phase, { label: `${state.phase} ${item.id}`, phase: kind.title })),
    (item) => siteConfirmed(`${state.phase}:${item.id}`, round),
  )
  attempted = ran.done.map((item) => `${state.phase}:${item.id}`)
  if (ran.siteRefused > 0) {
    await recordWhatCameBack(ran.done, state.phase, round)
    paused = `${REFUSED_PAUSED_NL} (${ran.siteRefused} van ${todo.length} agents van ronde ${round} stopten door een weigering van de site)`
    refusedPaused = true
    history.push({ round, phase: 'de site weigert de run', note: `${ran.siteRefused} agents` })
    break
  }
  if (ran.loggedOut > 0) {
    await recordWhatCameBack(ran.done, state.phase, round)
    paused = `${LOGIN_PAUSED_NL} (${ran.loggedOut} van ${todo.length} agents van ronde ${round} stopten door een verlopen inlogsessie)`
    loginPaused = true
    history.push({ round, phase: 'inlogsessie verlopen', note: `${ran.loggedOut} agents` })
    break
  }
  if (ran.blind > 0) {
    await recordWhatCameBack(ran.done, state.phase, round)
    imagesPaused = true
    paused = `${IMAGES_PAUSED_NL} (${ran.blind} van ${todo.length} agents van ronde ${round} konden de afbeeldingen niet zien)`
    history.push({ round, phase: 'afbeeldingen niet gezien', note: `${ran.blind} agents` })
    break
  }
  if (ran.siteDown > 0) {
    await recordWhatCameBack(ran.done, state.phase, round)
    paused = `${SITE_PAUSED_NL} (${ran.siteDown} van ${todo.length} agents van ronde ${round} stopten door een storing van de site)`
    history.push({ round, phase: 'storing van de site', note: `${ran.siteDown} agents` })
    break
  }
  if (ran.outage) {
    await recordWhatCameBack(ran.done, state.phase, round)
    paused = `${PAUSED_NL} (${ran.errors.length} van ${todo.length} agents van ronde ${round} stopten met een fout, de laatste: ${ran.errors.at(-1)})`
    history.push({ round, phase: 'storing', note: ran.errors.at(-1) })
    break
  }
}

if (paused) {
  log(paused)
  last = refusedPaused ? 'geweigerd' : loginPaused ? 'inlog' : imagesPaused ? 'afbeeldingen' : sweepPaused ? 'veegronde' : trafficPaused ? 'pauze' : 'storing'
}
// Twenty rounds without the toolbox saying it is done: the run is not finished, and that is said, not left to be guessed (#318).
// A site loep gave up on ends the run as well: waiting for it again can no longer help, and the gate says what was not measured.
const stopped = givenUp
  ? `de site weigert de run en loep heeft de site opgegeven; wat daarna gemeten moest worden is niet gemeten. Draai loep audit gate om te zien wat ontbreekt; de run gaat hier niet verder`
  : !paused && rounds === MAX_ROUNDS && last !== 'done' && last !== 'error' ? `na ${MAX_ROUNDS} rondes nog niet klaar (laatste fase: ${last}); draai pending om te zien wat er nog open staat, en start de werkstroom opnieuw` : null
if (stopped) log(stopped)
return { history, skipped, last, paused, stopped, voiceover, models: Object.fromEntries(ROLES.map((role) => [role, MODEL[role] || null])) }
