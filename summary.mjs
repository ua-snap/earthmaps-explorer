// Plain-language summaries of the series on screen.
//
// Every number is computed here, in code. The server shows the template text
// below straight away, then may ask Claude to reword it: Claude gets only the
// facts from summaryFacts(), and its text is used only if every number in it
// appears in those facts (numbersFromFacts). Otherwise the template stays.

import { variables, months, placeLabel, parsePointPlace, displayUnit, baselineLabel } from './climate.mjs'

const MIN_WINDOW_YEARS = 1
const MAX_WINDOW_YEARS = 10
const MIN_TREND_YEARS = 10 // shorter series get no per-decade trend
const MAX_SUMMARY_CHARS = 900

const mean = (values) => values.reduce((a, b) => a + b, 0) / values.length
const round1 = (n) => Math.round(n * 10) / 10
const capitalize = (s) => s.charAt(0).toUpperCase() + s.slice(1)

/** Least-squares slope per year through (years[i], values[i]) for the present values. */
function slopePerYear(years, values) {
  const points = years.map((year, i) => [year, values[i]]).filter(([, v]) => Number.isFinite(v))
  if (points.length < 2) return null
  const mx = mean(points.map(([x]) => x))
  const my = mean(points.map(([, y]) => y))
  const sxy = points.reduce((sum, [x, y]) => sum + (x - mx) * (y - my), 0)
  const sxx = points.reduce((sum, [x]) => sum + (x - mx) ** 2, 0)
  return sxx ? sxy / sxx : null
}

/** Years and mean of the present values in years[from..to). */
function windowOf(years, values, from, to) {
  const present = values.slice(from, to).filter(Number.isFinite)
  return present.length ? { years: [years[from], years[to - 1]], mean: mean(present) } : null
}

/** Numbers as shown everywhere in the summary: one decimal, unit attached. */
function formatter(unit) {
  const join = (text) => (unit === '%' ? text + '%' : text + ' ' + unit)
  const fixed = (n) => (Object.is(Number(n.toFixed(1)), -0) ? 0 : n).toFixed(1) // no "-0.0"
  return {
    value: (n) => join(fixed(n)),
    signed: (n) => join((n > 0 && fixed(n) !== '0.0' ? '+' : '') + fixed(n)),
    plain: (n) => join(fixed(Math.abs(n))),
  }
}

const span = ([from, to]) => (from === to ? String(from) : `${from}–${to}`)
const scenarioLabel = (scenario) => (scenario === 'historical' ? 'the historical run' : scenario.toUpperCase())

/**
 * The facts behind a summary, as display strings (what Claude may quote).
 * @param rows      series rows from series(): {place, scenario, values}
 * @param selection a validated selection
 */
export function summaryFacts(rows, selection) {
  const { start, end, month, model, variable } = selection
  const label = variables[variable][0]
  const format = formatter(displayUnit(selection))
  // In change mode the values are changes from a baseline, so levels carry a sign too.
  const level = selection.baseline ? format.signed : format.value
  const years = Array.from({ length: end - start + 1 }, (_, i) => start + i)
  // Compare the first and last quarter of the period (1 to 10 years each).
  const width = Math.min(MAX_WINDOW_YEARS, Math.max(MIN_WINDOW_YEARS, Math.floor(years.length / 4)))

  const series = rows.map((row) => {
    const early = windowOf(years, row.values, 0, width)
    const late = windowOf(years, row.values, years.length - width, years.length)
    const present = row.values.map((v, i) => [years[i], v]).filter(([, v]) => Number.isFinite(v))
    const place = placeLabel(row.place)
    const fact = {
      place,
      where: (parsePointPlace(row.place) ? 'at ' : 'in ') + place,
      scenario: scenarioLabel(row.scenario),
    }
    if (!early || !late || !present.length) return { ...fact, enoughData: false }

    const high = present.reduce((a, b) => (b[1] > a[1] ? b : a))
    const low = present.reduce((a, b) => (b[1] < a[1] ? b : a))
    const slope = present.length >= MIN_TREND_YEARS ? slopePerYear(years, row.values) : null
    const change = round1(late.mean) - round1(early.mean) // from the averages as shown, so the sentence adds up
    return {
      ...fact,
      enoughData: true,
      ...(selection.baseline && { baselineAverage: format.value(row.baseline) }),
      periodAverage: level(mean(present.map(([, v]) => v))),
      early: { years: span(early.years), average: level(early.mean) },
      late: { years: span(late.years), average: level(late.mean) },
      direction: format.signed(change).startsWith('+') ? 'up' : format.signed(change).startsWith('-') ? 'down' : 'flat',
      change: format.signed(change),
      changeSize: format.plain(change),
      trendPerDecade: slope === null ? null : format.signed(slope * 10),
      highest: { year: high[0], value: level(high[1]) },
      lowest: { year: low[0], value: level(low[1]) },
    }
  })

  return {
    measure: month
      ? `${months[month]} ${label.toLowerCase()}`
      : `annual ${label.startsWith('Mean ') ? '' : 'average '}${label.toLowerCase()}`, // month 0: mean of all twelve months
    model: model === 'Ensemble' ? 'the CMIP6 model ensemble' : `the ${model} CMIP6 model`,
    period: span([start, end]),
    // Change mode: every level above is a change from the series' own baseline average.
    ...(selection.baseline && {
      changeFrom: `the ${baselineLabel} modelled historical average`,
      baselineYears: baselineLabel,
    }),
    series,
  }
}

/** One sentence per series, then a comparison of period averages across places. */
export function summaryText(facts) {
  const sentences = facts.series.map((s) => {
    if (!s.enoughData) return `There are not enough values for ${s.place} under ${s.scenario} to summarise.`
    const past = s.scenario === 'the historical run'
    const where = capitalize(past ? `${s.where}, in ${s.scenario},` : `${s.where} under ${s.scenario},`)
    const trend = s.trendPerDecade ? ` (a trend of ${s.trendPerDecade} per decade)` : ''
    if (facts.changeFrom) {
      const verb = past ? 'averaged' : 'is projected to average'
      return `${where} ${facts.measure} ${verb} ${s.early.average} in ${s.early.years} and ${s.late.average} in ${s.late.years} compared with its ${facts.baselineYears} average of ${s.baselineAverage}${trend}.`
    }
    if (s.direction === 'flat') {
      const verb = past ? 'stayed' : 'is projected to stay'
      return `${where} ${facts.measure} ${verb} near ${s.periodAverage}, averaging ${s.early.average} in ${s.early.years} and ${s.late.average} in ${s.late.years}${trend}.`
    }
    const move = s.direction === 'up' ? ['rose', 'rise'] : ['fell', 'fall']
    const verb = past ? move[0] : `is projected to ${move[1]}`
    return `${where} ${facts.measure} ${verb} by ${s.changeSize}, from an average of ${s.early.average} in ${s.early.years} to ${s.late.average} in ${s.late.years}${trend}.`
  })

  // Compare places on their first scenario, using the period averages from the stat cards.
  const firstScenario = facts.series[0]?.scenario
  const compared = facts.series.filter((s) => s.scenario === firstScenario && s.enoughData)
  if (compared.length > 1) {
    const list = compared.map((s) => `${s.place} ${s.periodAverage}`)
    const what = facts.changeFrom ? 'average change' : 'average'
    sentences.push(`Over ${facts.period}, the ${what} is ${list.slice(0, -1).join(', ')} and ${list.at(-1)}.`)
  }
  sentences.push(`Values are from ${facts.model}.`)
  return sentences.join(' ')
}

// ---------------------------------------------------------------------------
// Claude's wording, checked
// ---------------------------------------------------------------------------

export const summarySystemPrompt = [
  `You reword climate summaries for a general audience, in the plain, calm style of Northern Climate Reports.`,
  `You get computed facts as JSON and a draft written from them.`,
  `Write 2-4 short sentences, at most 90 words, as plain text: no markdown, lists, headings or preamble.`,
  `Use only the given facts. Copy every number exactly as written, with its unit; never round, convert, add or compute numbers.`,
  `Write scenarios as given (for example SSP585) and say that values are model projections from the given model.`,
  `If the user's question is included, answer it only as far as the facts allow.`,
  `If you cannot follow these rules, reply with the draft unchanged.`,
].join(' ')

/** The message sent to Claude: the facts, the draft and (optionally) the user's question. */
export function summaryPrompt(facts, draft, question) {
  return [question ? `User's question: ${question}` : '', `Facts: ${JSON.stringify(facts)}`, `Draft: ${draft}`]
    .filter(Boolean)
    .join('\n\n')
}

const numbersIn = (text) => (String(text).match(/\d+(?:\.\d+)?/g) || []).map(Number)

/** True if every number in `text` appears somewhere in `facts` (signs aside). */
export function numbersFromFacts(text, facts) {
  const allowed = new Set(numbersIn(JSON.stringify(facts)))
  return numbersIn(text).every((n) => allowed.has(n))
}

/** Claude's reply as a usable summary, or null if it breaks the rules. */
export function checkedSummary(reply, facts) {
  const text = String(reply)
    .trim()
    .replace(/^["“]|["”]$/g, '')
  if (!text || text.length > MAX_SUMMARY_CHARS || /[#*`<>]|^\s*-\s/m.test(text)) return null
  return numbersFromFacts(text, facts) ? text : null
}
