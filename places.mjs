// Community search, shared by the server and the browser.
//
// data/places.json maps each place key to [lat, lon]; data/place-names.json
// gives its region and any alternative names (often the name in an Indigenous
// language, or a former name such as Barrow for Utqiaġvik). Both are built by
// scripts/update-places.mjs. Matching ignores case, accents and punctuation,
// so "utqiagvik", "Barrow" and "whitehorse yt" all find their community.

// Letters that Unicode normalisation doesn't reduce to a plain Latin letter.
const LETTERS = { ł: 'l', ŋ: 'ng', ø: 'o', æ: 'ae', ı: 'i', ß: 'ss' }

/** "Łutselkʼe" -> "lutselke", "Whitehorse, YT" -> "whitehorse yt". */
export function normalizeName(text) {
  return String(text)
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '') // accents and other combining marks
    .replace(/[łŋøæıß]/g, (letter) => LETTERS[letter])
    .replace(/['’ʼ`]/g, '') // apostrophes join a word ("K'qizaghetnu")
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

/** Search entries for every place: {key, name, region, alt, terms}. */
export function placeIndex(places, names) {
  return Object.keys(places).map((key) => {
    const { region = '', alt = [] } = names[key] || {}
    const name = key.replace(/, (YT|NT|BC)$/, '')
    return {
      key,
      name,
      region,
      alt,
      terms: [normalizeName(name), normalizeName(key)],
      altTerms: alt.map(normalizeName),
    }
  })
}

// Lower is better: the whole name, the start of it, the start of a later word, anywhere in it.
function termScore(term, query) {
  if (term === query) return 0
  if (term.startsWith(query)) return 1
  if (term.includes(' ' + query)) return 2
  if (term.includes(query)) return 3
  return Infinity
}

/**
 * Up to `limit` places matching what the user typed, best first. A match on
 * an alternative name ranks just below the same kind of match on the name, and
 * reports that name in `via`.
 */
export function searchPlaces(index, text, limit = 8) {
  const query = normalizeName(text)
  if (!query) return []
  const matches = []
  for (const entry of index) {
    let score = Math.min(...entry.terms.map((term) => termScore(term, query)))
    let via = null
    entry.altTerms.forEach((term, i) => {
      const altScore = termScore(term, query) + 0.5
      if (altScore < score) [score, via] = [altScore, entry.alt[i]]
    })
    if (score < Infinity) matches.push({ entry, score, via })
  }
  matches.sort((a, b) => a.score - b.score || a.entry.name.localeCompare(b.entry.name, 'en'))
  return matches.slice(0, limit).map(({ entry, via }) => ({
    key: entry.key,
    name: entry.name,
    region: entry.region,
    via,
  }))
}

/**
 * The place key a name refers to, or null. Exact keys pass through; otherwise
 * the name, key or an alternative name must match exactly once, ignoring case,
 * accents and punctuation. When names are shared ("Minto" in Alaska and the
 * Yukon), the one whose key matches wins.
 */
export function resolvePlace(index, text) {
  if (index.some((entry) => entry.key === text)) return text
  const query = normalizeName(text)
  if (!query) return null
  const found = index.filter((entry) => entry.terms.includes(query) || entry.altTerms.includes(query))
  if (found.length === 1) return found[0].key
  const byKey = found.filter((entry) => normalizeName(entry.key) === query)
  return byKey.length === 1 ? byKey[0].key : null
}
