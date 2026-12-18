// Local-only HTTP server for EarthMaps Explorer.
//
//   POST /ask     question + current selection -> A2UI messages (JSON)
//   GET  /raster  Zeus WMS precipitation PNG (see raster.mjs)
//   GET  /*       static files from dist/
//
// Natural-language questions are turned into a selection by the locally
// authenticated Claude Code CLI; the data itself always comes from EarthMaps.

import http from 'node:http'
import { readFileSync, existsSync } from 'node:fs'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { resolve, extname } from 'node:path'
import { initial, validate, series, messages, variables, models, scenarios, views } from './climate.mjs'
import { raster } from './raster.mjs'

// Resolve data/ and dist/ relative to this file, wherever it is launched from.
process.chdir(fileURLToPath(new URL('.', import.meta.url)))

const places = JSON.parse(readFileSync('data/places.json'))
const port = Number(process.env.PORT || 4173)
const origin = 'http://127.0.0.1:' + port
const preferSavedByDefault = process.env.PREFER_SAVED === '1'

const CLAUDE_TIMEOUT_MS = 90_000
const EARTHMAPS_TIMEOUT_MS = 35_000
const DATA_CACHE_LIMIT = 12
const MAX_BODY_BYTES = 8192
const MAX_QUESTION_LENGTH = 600

const run = promisify(execFile)

// ---------------------------------------------------------------------------
// Claude: question -> selection
// ---------------------------------------------------------------------------

function systemPrompt(previous) {
  return [
    `You design A2UI climate surfaces.`,
    `Output ONLY a JSON object like ${JSON.stringify(initial)}.`,
    `Choose views and order relevant to the user's request from ${views}.`,
    `ClimateMap plots selected community values with an optional separately labeled Zeus layer.`,
    `For a request to add a Rasdaman or Zeus precipitation overlay set overlay:true and include ClimateMap.`,
    `It is the first day of the selected month (July for annual charts), 7ModelAvg, only from 1965.`,
    `It does not change the community variable.`,
    `TrendChart shows years, DataTable raw annual or monthly series.`,
    `For broad queries include all.`,
    `No text outside JSON.`,
    `Use previous state for followups.`,
    `Use 1-3 exact Alaska community names.`,
    `Variable codes ${JSON.stringify(variables)}.`,
    `Only one model from ${models}.`,
    `Use Ensemble by default.`,
    `1-3 scenarios from ${scenarios}.`,
    `Historical 1950-2014, projected 2015-2100.`,
    `Integers start/end inclusive at most 61 years, month 1-12 or 0 for average of all twelve monthly values.`,
    `Default July 2030-2050 SSP585 for unspecified projected temperature.`,
    `For unsupported questions, seasons, metrics or ambiguity return {"clarify":"short helpful clarification"}.`,
    `Never fabricate data or execute tools.`,
    `Previous state: ${JSON.stringify(previous)}`,
  ].join(' ')
}

/** Run `claude -p` with no tools, no MCP servers and no saved session. */
async function askClaude(question, previous) {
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
    systemPrompt(previous),
    '--',
    'Climate question: ' + question,
  ]

  const pending = run(process.env.CLAUDE_BIN || 'claude', args, {
    cwd: tmpdir(),
    env,
    timeout: CLAUDE_TIMEOUT_MS,
    maxBuffer: 65536,
  })
  pending.child.stdin.end() // otherwise the CLI waits for piped input
  return (await pending).stdout
}

/** Ask Claude for a selection object (not yet validated). */
async function plan(question, previous) {
  let stdout
  try {
    stdout = await askClaude(question, previous)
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
  const [lat, lon] = places[place]
  // Written as "-149.90" so the URL matches the one the bundled Anchorage file came from.
  const lonText = place === 'Anchorage' ? '-149.90' : lon
  return `https://earthmaps.io/cmip6/point/${lat}/${lonText}/${p.start}/${p.end}?vars=${p.variable}`
}

/** Bundled responses exist for Fairbanks and Anchorage, mean temperature, 2030–2050. */
function hasBundledData(place, p) {
  return ['Fairbanks', 'Anchorage'].includes(place) && p.start >= 2030 && p.end <= 2050 && p.variable === 'tas'
}

function loadBundled(place, p, url) {
  return {
    raw: JSON.parse(readFileSync('data/' + place + '.json')),
    source: 'Bundled EarthMaps',
    url: url.replace(`/${p.start}/${p.end}?`, '/2030/2050?'),
  }
}

/**
 * Get the raw EarthMaps response for one place. Order: bundled file (if
 * preferred), in-memory cache, live API, then bundled file as a fallback.
 */
async function getData(place, p, preferSaved) {
  const url = earthmapsUrl(place, p)
  const bundled = hasBundledData(place, p)

  if (bundled && preferSaved) return loadBundled(place, p, url)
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
    if (bundled) return loadBundled(place, p, url)
    throw Error('EarthMaps could not return data for ' + place + '. Try the saved July comparison.')
  }
}

// ---------------------------------------------------------------------------
// /ask: request body -> A2UI messages
// ---------------------------------------------------------------------------

async function answer(body) {
  const previous = validate(body.selection || initial, places)

  const question = body.question
  if (question && (typeof question !== 'string' || question.length > MAX_QUESTION_LENGTH)) {
    throw Error('Question too long')
  }

  // With a question, Claude proposes the next selection; otherwise use the manual one.
  const p = question ? validate(await plan(question, previous), places) : previous

  const preferSaved = body.saved || preferSavedByDefault
  const results = await Promise.all(p.places.map((place) => getData(place, p, preferSaved)))

  // One series per place × scenario, place-major (the front end's colours rely on this order).
  const rows = results.flatMap(({ raw }, i) => p.scenarios.map((s) => series(raw, p, p.places[i], s)))
  if (!rows.some((row) => row.values.some((v) => v !== null))) {
    throw Error('No complete values for this combination. Try another model, variable or scenario.')
  }

  const sources = results.map(({ url, source }) => ({ url, source }))
  return messages(p, { selection: p, series: rows, sources })
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

const CONTENT_TYPES = {
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.html': 'text/html',
  '.png': 'image/png',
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

async function handleAsk(req, send) {
  // Require a same-origin JSON POST (blocks simple cross-site form posts).
  if (req.headers.origin !== origin || req.headers['content-type'] !== 'application/json') return send({}, 403)
  if (busy) return send({ error: 'One request at a time, please.' }, 429)

  busy = true
  try {
    return send(await answer(JSON.parse(await readBody(req))))
  } finally {
    busy = false
  }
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
      if (req.method !== 'GET') return send({}, 405)
      if (url.pathname === '/raster') return send(await raster(url.searchParams), 200, 'image/png')
      return serveStatic(url.pathname, send)
    } catch (e) {
      send({ error: e.message }, 400)
    }
  })
  .listen(port, '127.0.0.1', () => console.log('EarthMaps Explorer  ' + origin))
