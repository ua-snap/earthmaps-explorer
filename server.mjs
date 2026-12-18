// Local-only HTTP server for EarthMaps Explorer.
//
//   POST /ask     question + current selection -> A2UI messages (JSON)
//   POST /point   clicked lat/lon + selection -> values there (see point.mjs)
//   POST /summary summary id from /ask -> Claude's checked wording (see summary.mjs)
//   POST /report  place + units + section (permafrost, wildfire, hydrology or beetles) -> that section (see report.mjs)
//   GET  /wms/catalog  WMS layers from SNAP's GeoServer and Rasdaman (see wms.mjs)
//   GET  /*       static files from dist/
//
// Natural-language questions are turned into a selection by the locally
// authenticated Claude Code CLI; the data itself always comes from EarthMaps.
// Claude also rewords the summary, whose numbers are computed here.

import http from 'node:http'
import { readFileSync, existsSync } from 'node:fs'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { resolve, extname } from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  initial,
  validate,
  series,
  messages,
  variables,
  models,
  scenarios,
  views,
  placeCoords,
  placeLabel,
  parsePointPlace,
  BASELINE,
  baselineLabel,
} from './climate.mjs'
import { getCatalog, publicCatalog, validateLayers, promptIndex, MAX_LAYERS } from './wms.mjs'
import { checkPoint, explorePoint } from './point.mjs'
import { summaryFacts, summaryText, summarySystemPrompt, summaryPrompt, checkedSummary } from './summary.mjs'
import { reportSection } from './report.mjs'
import { placeIndex, resolvePlace } from './places.mjs'

// Resolve data/ and dist/ relative to this file, wherever it is launched from.
process.chdir(fileURLToPath(new URL('.', import.meta.url)))

const places = JSON.parse(readFileSync('data/places.json'))
const placeSearch = placeIndex(places, JSON.parse(readFileSync('data/place-names.json')))
const port = Number(process.env.PORT || 4173)
const origin = 'http://127.0.0.1:' + port
const preferSavedByDefault = process.env.PREFER_SAVED === '1'

const CLAUDE_TIMEOUT_MS = 90_000
const EARTHMAPS_TIMEOUT_MS = 35_000
const DATA_CACHE_LIMIT = 12
const MAX_BODY_BYTES = 8192
const MAX_QUESTION_LENGTH = 600
const SUMMARY_STORE_LIMIT = 20

const run = promisify(execFile)

// ---------------------------------------------------------------------------
// Claude: question -> selection
// ---------------------------------------------------------------------------

function systemPrompt(previous, catalog) {
  return [
    `You design A2UI climate surfaces.`,
    `Output ONLY a JSON object like ${JSON.stringify(initial)}.`,
    `Choose views and order relevant to the user's request from ${views}.`,
    `ClimateMap plots selected community values and can show WMS map layers.`,
    `Map layers do not change the community variable or series.`,
    `TrendChart shows years, DataTable raw annual or monthly series.`,
    `PlaceReport reports permafrost, wildfire, hydrology and spruce beetle data for each place (independent of variable, scenario and years); include it for those topics or when asked for a report.`,
    `For broad queries include all.`,
    `No text outside JSON.`,
    `Use previous state for followups.`,
    `Use 1-3 places: community names in Alaska, the Yukon, the Northwest Territories or northern British Columbia (Canadian ones as "Whitehorse, YT", "Inuvik, NT", "Atlin, BC"), or map points written "lat,lon" with 4 decimals (e.g. "64.6830,-148.5380").`,
    `For a place that is not a listed community, use its coordinates as a point.`,
    `Keep point places from the previous state unless asked to remove them; use a point when the user gives coordinates.`,
    `Variable codes ${JSON.stringify(variables)}.`,
    `Only one model from ${models}.`,
    `Use Ensemble by default.`,
    `1-3 scenarios from ${scenarios}.`,
    `Historical 1950-2014, projected 2015-2100.`,
    `Integers start/end inclusive at most 61 years, month 1-12 or 0 for average of all twelve monthly values.`,
    `Default July 2030-2050 SSP585 for unspecified projected temperature.`,
    `"units" is "metric" or "us" (°F, mph, inches); keep the previous units unless asked.`,
    `"baseline" true shows each series as change from its own ${baselineLabel} modelled historical average; use it for "change", "warming since" or "compared with the past"; keep the previous value unless asked.`,
    `For unsupported questions, seasons, metrics or ambiguity return {"clarify":"short helpful clarification"}.`,
    `Never fabricate data or execute tools.`,
    ...layerInstructions(catalog),
    `Previous state: ${JSON.stringify(previous)}`,
  ].join(' ')
}

/** Prompt text describing map layers, or a note that the catalog is unavailable. */
function layerInstructions(catalog) {
  if (!catalog) return [`Map layers are unavailable right now; keep "layers" as in the previous state.`]
  return [
    `"layers" lists 0-${MAX_LAYERS} WMS map layers drawn on ClimateMap, bottom to top, as {"id","style","dims","opacity"}.`,
    `Add a layer only when the user asks for a map layer, overlay or a dataset shown below; include ClimateMap when layers are present.`,
    `Keep previous layers on followups unless asked to remove or change them.`,
    `Use only ids from the index below. rasdaman layers: choose the style whose description matches the requested era, model or scenario; dims stay {}.`,
    `geoserver layers: style may be "" for the default; set dims only to listed values.`,
    `opacity 0.1-1, default 0.75.`,
    `If no listed layer fits, return {"clarify":"..."} naming close matches.`,
    `Layer index (id | title | styles or dimensions):\n${promptIndex(catalog)}\n`,
  ]
}

/**
 * Run `claude -p` with no tools, no MCP servers and no saved session.
 * Returns execFile's promise, whose `.child` can be killed.
 */
function runClaude(system, prompt) {
  // Drop API credentials so the CLI uses the user's own login.
  const env = { ...process.env }
  delete env.ANTHROPIC_API_KEY
  delete env.ANTHROPIC_AUTH_TOKEN

  const args = [
    '-p',
    '--output-format',
    'text',
    '--tools',
    '',
    '--strict-mcp-config',
    '--mcp-config',
    '{"mcpServers":{}}',
    '--no-session-persistence',
    '--system-prompt',
    system,
    '--',
    prompt,
  ]

  const pending = run(process.env.CLAUDE_BIN || 'claude', args, {
    cwd: tmpdir(),
    env,
    timeout: CLAUDE_TIMEOUT_MS,
    maxBuffer: 65536,
  })
  pending.child.stdin.end() // otherwise the CLI waits for piped input
  return pending
}

/** Ask Claude for a selection object (not yet validated). */
async function plan(question, previous, catalog) {
  let stdout
  try {
    stdout = (await runClaude(systemPrompt(previous, catalog), 'Climate question: ' + question)).stdout
  } catch {
    throw Error(
      'Claude Code unavailable. Check claude auth status and claude -p in your terminal. Manual controls still work.',
    )
  }

  // Tolerate a ```json fenced reply.
  const json = stdout
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
  try {
    return JSON.parse(json)
  } catch {
    throw Error('Claude did not return a usable climate selection. Try a more specific question.')
  }
}

// ---------------------------------------------------------------------------
// EarthMaps: selection -> raw data per place
// ---------------------------------------------------------------------------

const dataCache = new Map()

function earthmapsUrl(place, p) {
  const [lat, lon] = placeCoords(place, places)
  // Written as "-149.90" so the URL matches the one the bundled Anchorage file came from.
  const lonText = place === 'Anchorage' ? '-149.90' : lon
  return `https://earthmaps.io/cmip6/point/${lat}/${lonText}/${p.start}/${p.end}?vars=${p.variable}`
}

// Bundled EarthMaps responses (mean temperature) for the offline demo: the
// July 2030–2050 comparison and the 1981–2010 baseline for change mode.
const BUNDLED_PLACES = ['Fairbanks', 'Anchorage']
const BUNDLED_RANGES = [
  { start: 2030, end: 2050, file: (place) => `data/${place}.json` },
  { start: BASELINE.start, end: BASELINE.end, file: (place) => `data/${place}-${BASELINE.start}-${BASELINE.end}.json` },
]

/** The bundled range covering this request, if any. */
function bundledRange(place, p) {
  if (!BUNDLED_PLACES.includes(place) || p.variable !== 'tas') return null
  return BUNDLED_RANGES.find((range) => p.start >= range.start && p.end <= range.end) || null
}

function loadBundled(place, p, url, range) {
  return {
    raw: JSON.parse(readFileSync(range.file(place))),
    source: 'Bundled EarthMaps',
    url: url.replace(`/${p.start}/${p.end}?`, `/${range.start}/${range.end}?`),
  }
}

/**
 * Get the raw EarthMaps response for one place. Order: bundled file (if
 * preferred), in-memory cache, live API, then bundled file as a fallback.
 */
async function getData(place, p, preferSaved) {
  const url = earthmapsUrl(place, p)
  const bundled = bundledRange(place, p)

  if (bundled && preferSaved) return loadBundled(place, p, url, bundled)
  if (dataCache.has(url)) return { raw: dataCache.get(url), source: 'Session cache', url }

  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(EARTHMAPS_TIMEOUT_MS) })
    if (!response.ok) throw Error()
    const raw = await response.json()
    if (!raw || typeof raw !== 'object' || !Object.keys(raw).length) throw Error()

    if (dataCache.size >= DATA_CACHE_LIMIT) dataCache.delete(dataCache.keys().next().value)
    dataCache.set(url, raw)
    return { raw, source: 'Live EarthMaps', url }
  } catch {
    if (bundled) return loadBundled(place, p, url, bundled)
    throw Error('EarthMaps could not return data for ' + place + '. Try the saved July comparison.')
  }
}

// ---------------------------------------------------------------------------
// /ask: request body -> A2UI messages
// ---------------------------------------------------------------------------

/** The WMS catalog, or null if neither server could be read. */
async function catalogOrNull() {
  try {
    return await getCatalog()
  } catch {
    return null
  }
}

/**
 * The place key Claude meant: names are matched ignoring case, accents and
 * punctuation, and alternative names count ("Barrow" -> "Utqiaġvik").
 */
function knownPlace(place) {
  if (typeof place !== 'string' || parsePointPlace(place)) return place
  const key = resolvePlace(placeSearch, place)
  if (!key) throw Error(`"${place}" is not in the community list. Search for a place, or click the map to use a point.`)
  return key
}

/** Validate the generic selection, then its map layers against the catalog. */
function validateSelection(selection, catalog) {
  const p = validate(selection, places)
  if (p.layers.length && !catalog)
    throw Error('The WMS layer catalog is unavailable. Remove the map layers or try again.')
  p.layers = catalog ? validateLayers(p.layers, catalog) : []
  return p
}

async function answer(body) {
  const catalog = await catalogOrNull()
  const previous = validateSelection(body.selection || initial, catalog)

  const question = body.question
  if (question && (typeof question !== 'string' || question.length > MAX_QUESTION_LENGTH)) {
    throw Error('Question too long')
  }

  // With a question, Claude proposes the next selection; otherwise use the manual one.
  let p = previous
  if (question) {
    const proposal = await plan(question, previous, catalog)
    // If Claude leaves out "layers", keep the current ones.
    if (proposal && !proposal.clarify && proposal.layers === undefined) proposal.layers = previous.layers
    if (Array.isArray(proposal?.places)) proposal.places = proposal.places.map(knownPlace)
    p = validateSelection(proposal, catalog)
  }

  const preferSaved = body.saved || preferSavedByDefault
  const baselineYears = { ...p, ...BASELINE }
  const [results, baselines] = await Promise.all([
    Promise.all(p.places.map((place) => getData(place, p, preferSaved))),
    p.baseline ? Promise.all(p.places.map((place) => getData(place, baselineYears, preferSaved))) : [],
  ])

  // One series per place × scenario, place-major (the front end's colours rely on this order).
  const rows = results.flatMap(({ raw }, i) =>
    p.scenarios.map((s) => series(raw, p, p.places[i], s, baselines[i]?.raw)),
  )
  if (p.baseline && rows.some((row) => row.baseline === null)) {
    throw Error(
      `EarthMaps has no ${baselineLabel} baseline for ${p.model} here. Try the Ensemble or turn off change mode.`,
    )
  }
  if (!rows.some((row) => row.values.some((v) => v !== null))) {
    throw Error('No complete values for this combination. Try another model, variable or scenario.')
  }

  const sources = results.map(({ url, source }, i) => ({ url, source, baselineUrl: baselines[i]?.url }))
  const summary = storeSummary(summaryFacts(rows, p), question)
  const reports = p.places.map((place) => ({ place, label: placeLabel(place) })) // PlaceReport loads each via /report
  return messages(p, { selection: p, series: rows, sources, summary, reports })
}

// ---------------------------------------------------------------------------
// /summary: Claude rewords the computed summary
// ---------------------------------------------------------------------------

// Summary id -> {facts, draft, question, reworded}. The browser only ever sends
// an id back, so Claude sees nothing but facts computed here.
const summaries = new Map()

function storeSummary(facts, question) {
  const id = randomUUID()
  const draft = summaryText(facts)
  if (summaries.size >= SUMMARY_STORE_LIMIT) summaries.delete(summaries.keys().next().value)
  summaries.set(id, { facts, draft, question: question || '' })
  return { id, text: draft }
}

let summaryRun = null // the Claude process for the latest /summary; a newer request stops it

async function handleSummary(req, send) {
  if (!isSameOriginJson(req)) return send({}, 403)
  const { id } = JSON.parse(await readBody(req))
  const entry = summaries.get(id)
  if (!entry) return send({ error: 'Unknown summary' }, 404)
  if (entry.reworded) return send({ text: entry.reworded })

  summaryRun?.child.kill()
  const pending = runClaude(summarySystemPrompt, summaryPrompt(entry.facts, entry.draft, entry.question))
  summaryRun = pending
  try {
    const text = checkedSummary((await pending).stdout, entry.facts)
    if (!text) return send({ error: 'Claude’s wording did not match the computed numbers.' }, 422)
    entry.reworded = text
    return send({ text })
  } catch {
    return send({ error: 'Claude is unavailable, so the computed summary is shown.' }, 503)
  } finally {
    if (summaryRun === pending) summaryRun = null
  }
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

const CONTENT_TYPES = {
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.html': 'text/html',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
}

let busy = false // only one /ask at a time; each may spawn a Claude process

async function readBody(req) {
  let raw = ''
  for await (const chunk of req) {
    raw += chunk
    if (raw.length > MAX_BODY_BYTES) throw Error('Request too large')
  }
  return raw
}

/** Same-origin JSON POSTs only (blocks simple cross-site form posts). */
const isSameOriginJson = (req) => req.headers.origin === origin && req.headers['content-type'] === 'application/json'

async function handleAsk(req, send) {
  if (!isSameOriginJson(req)) return send({}, 403)
  if (busy) return send({ error: 'One request at a time, please.' }, 429)

  busy = true
  try {
    return send(await answer(JSON.parse(await readBody(req))))
  } finally {
    busy = false
  }
}

/** Place report for one known community or map point, in the chosen units. */
async function handleReport(req, send) {
  if (!isSameOriginJson(req)) return send({}, 403)
  const { place, units, section } = JSON.parse(await readBody(req))
  const p = validate({ ...initial, places: [place], units }, places) // checks the place and units
  return send(await reportSection(section, placeCoords(p.places[0], places), p.units))
}

/** Values at a clicked map point for the current selection and layers. */
async function handlePoint(req, send) {
  if (!isSameOriginJson(req)) return send({}, 403)
  const body = JSON.parse(await readBody(req))
  const point = checkPoint(Number(body.lat), Number(body.lon))
  const catalog = await catalogOrNull()
  const selection = validateSelection(body.selection || initial, catalog)
  return send(await explorePoint(point, selection, catalog, places))
}

function serveStatic(pathname, send) {
  const root = resolve('dist')
  const path = resolve(root, '.' + (pathname === '/' ? '/index.html' : pathname))
  if (!path.startsWith(root + '/') || !existsSync(path)) return send({}, 404)
  return send(readFileSync(path), 200, CONTENT_TYPES[extname(path)] || 'application/octet-stream')
}

http
  .createServer(async (req, res) => {
    const send = (data, status = 200, type = 'application/json') => {
      res.writeHead(status, {
        'Content-Type': type,
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
        'Cache-Control': 'no-store',
      })
      res.end(type === 'application/json' ? JSON.stringify(data) : data)
    }

    // Loopback only: reject other Host headers (DNS rebinding) and foreign origins.
    if (req.headers.host !== '127.0.0.1:' + port || (req.headers.origin && req.headers.origin !== origin)) {
      return send({}, 403)
    }

    try {
      const url = new URL(req.url, origin)
      if (req.method === 'POST' && url.pathname === '/ask') return await handleAsk(req, send)
      if (req.method === 'POST' && url.pathname === '/point') return await handlePoint(req, send)
      if (req.method === 'POST' && url.pathname === '/summary') return await handleSummary(req, send)
      if (req.method === 'POST' && url.pathname === '/report') return await handleReport(req, send)
      if (req.method !== 'GET') return send({}, 405)
      if (url.pathname === '/wms/catalog') return send(publicCatalog(await getCatalog()))
      return serveStatic(url.pathname, send)
    } catch (e) {
      send({ error: e.message }, 400)
    }
  })
  .listen(port, '127.0.0.1', () => {
    console.log('EarthMaps Explorer  ' + origin)
    // Start loading the WMS catalog now; the first build reads ~140 MB from Zeus.
    getCatalog().then(
      (catalog) => console.log(`WMS catalog: ${catalog.layers.length} layers`),
      (e) => console.error('WMS catalog unavailable: ' + e.message),
    )
  })
