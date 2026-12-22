'use strict'

const DAY = 86400000
const unavailable = 'Whentofly is not answering. Try again in a few minutes.'
const limit = 'Too many searches today. Try again tomorrow.'
const invalid = 'Choose two different places from the suggestions and 1 to 9 adults.'
const iso = time => new Date(time).toISOString().slice(0, 10)
const validDate = d => typeof d === 'string' && Number.isFinite(Date.parse(d)) && iso(Date.parse(d)) === d
const place = value => typeof value === 'string' && /^(city|airport):[A-Z]{3}$/.test(value)

function schedule({ start_date: start, end_date: end, currency }, now) {
  const today = iso(now)
  if (!validDate(start) || !validDate(end) || start > end)
    return { message: 'Add start and end dates to your trip to see flights.' }
  if (end < today) return { message: 'This trip is over. Choose future dates to see flights.' }
  if (start <= today) return { message: 'This trip has already started. Choose future dates to see flights.' }
  if (start === end) return { message: 'Your trip starts and ends on the same day. Add a night to see return flights.' }
  if (end > iso(now + 365 * DAY)) return { message: 'It may be too early for airlines to sell these flights. Check within a year of your return.' }
  if (typeof currency !== 'string' || !/^[A-Z]{3}$/.test(currency))
    return { message: 'Set a three-letter currency in your trip to see prices.' }
  return { start, end, currency }
}

function search({ start, end, currency }, { from, to, adults, flexible }, now) {
  const days = (Date.parse(end) - Date.parse(start)) / DAY
  const shift = flexible ? 3 * DAY : 0
  const earliest = iso(Math.max(now, Date.parse(start) - shift))
  const latest = iso(Math.min(Date.parse(earliest) + 365 * DAY, Date.parse(end) + shift))
  return { from, to, earliest, latest, min_days: Math.max(1, days - Number(flexible)),
    max_days: Math.min(365, days + Number(flexible)), adults, currency }
}

function booking(url) {
  if (typeof url !== 'string' || !/^https:\/\/whentofly\.io\/book\/[^\s\\]+$/.test(url)) return null
  const parsed = new URL(url)
  return parsed.pathname.startsWith('/book/') && parsed.pathname.length > 6 ? url : null
}

function fare(row, { start, end, currency, from, to }, today) {
  const { departure_date: out, return_date: back, price } = row
  if (!validDate(out) || !validDate(back) || out < today || back <= out) return
  const shift = (Date.parse(out) - Date.parse(start)) / DAY
  const home = (Date.parse(back) - Date.parse(end)) / DAY
  if (Math.abs(shift) > 3 || Math.abs(home) > 3 || Math.abs(home - shift) > 1) return
  if (price?.currency !== currency || !Number.isFinite(price.amount) || price.amount <= 0 ||
      (row.price_scope && row.price_scope !== 'per_adult')) throw new Error()
  const origin = row.origin_airport || row.origin || from.slice(-3)
  const destination = row.destination_airport || row.destination || to.slice(-3)
  return {
    amount: price.amount, shift, length: home - shift,
    airline: row.airline_name?.trim() || (row.airline ? 'Airline ' + row.airline : 'Airline unknown'),
    seller: row.action_provenance?.seller || row.gate || row.price_provenance?.seller || 'Seller unknown',
    opensFare: ['kiwi_direct', 'tp_fare_bound', 'serp_direct'].includes(row.action_provenance?.kind),
    link: booking(row.book_url),
    out: [out, origin, destination, row.outbound_departure_local, row.outbound_arrival_local, row.transfers],
    back: [back, row.return_origin_airport || destination, row.return_destination_airport || origin,
      row.return_departure_local, row.return_arrival_local, row.return_transfers]
  }
}

function interpret(data, dates, today) {
  const { metadata, results } = data
  if (!Array.isArray(results)) throw new Error()
  if (!dates) return { places: results.filter(p => place(p.value)).map(({ value, label, name, code }) =>
    ({ value, label, display: name ? name + ' (' + code + ')' : label })) }
  const rows = results.map(row => fare(row, dates, today)).filter(Boolean)
  const hints = metadata?.hints || []
  const limited = hints.some(h => h.live_source?.retry === 'not_today' ||
    h.live_source?.not_made?.some(r => r.reason?.endsWith('_daily_limit')))
  if (limited) return { rows, message: rows.length ? 'The daily limit was reached. Some fares may be missing.' : limit }
  const live = hints.map(h => h.live_source).filter(Boolean)
  const soon = live.find(source => source.retry === 'in_seconds')
  if ((metadata?.refresh_hint || soon) && !live.some(source => source.retry === 'later'))
    return { rows, retryAfter: metadata?.refresh_hint?.suggested_delay_seconds ?? soon?.retry_after_seconds ?? 5 }
  const pending = metadata?.failed_months?.length ||
    hints.some(h => h.suggested?.retry || h.live_source || h.fare_source)
  if (pending) return { rows, partial: true, message: 'Some fares are still unavailable. Check again later.' }
  return { rows }
}

function reply(body, status = 200) {
  return { status, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
}

module.exports = function flights({ channel, fetch, now = Date.now }) {
  if (!['out-trek', 'internal-test'].includes(channel)) throw new Error('Missing channel')
  const cache = new Map()
  const pending = new Map()
  const refreshes = new Map()
  let postgres = false

  function display(value) {
    for (const entry of cache.values()) {
      const match = entry.places?.find(p => p.value === value)
      if (match) return match.display
    }
  }

  function sql(statement) {
    let i = 0
    return postgres ? statement.replace(/\?/g, () => '$' + ++i) : statement
  }

  async function request(url, dates, refresh) {
    try {
      const response = await fetch(url, {
        headers: { 'User-Agent': 'trek-plugin-flight-prices/1.0.0' },
        redirect: 'error', signal: AbortSignal.timeout(12000)
      })
      if (response.status === 429) return { message: 'Too many searches at once. Try again in a few minutes.' }
      if (response.status === 503 && dates) {
        const seconds = Number(response.headers?.get('Retry-After') ?? 5)
        return { retryAfter: Number.isFinite(seconds) ? seconds : 5 }
      }
      if (!response.ok) throw new Error()
      const answer = interpret(await response.json(), dates, iso(now()))
      answer.checked = now()
      if (!answer.message && answer.retryAfter == null) {
        if (refresh) refreshes.set(url, answer.checked + 600000)
        if (cache.size >= 512) cache.delete(cache.keys().next().value)
        cache.set(url, answer)
      }
      return answer
    } catch {
      return { message: unavailable }
    }
  }

  async function lookup(path, params, dates, refresh) {
    const url = `https://whentofly.io/${path}?${new URLSearchParams({ ...params, ch: channel })}`
    if (pending.has(url)) return pending.get(url)
    const time = now()
    for (const [key, until] of refreshes) if (until <= time) refreshes.delete(key)
    for (const [key, entry] of cache) if (time - entry.checked >= 4 * 3600000) cache.delete(key)
    const cached = cache.get(url)
    if (refresh && refreshes.has(url))
      return { ...cached, message: 'Please wait ten minutes between checks.' }
    if (!refresh && cached) return cached
    const promise = request(url, dates, refresh).finally(() => pending.delete(url))
    pending.set(url, promise)
    return promise
  }

  function route(path, run) {
    return { method: 'POST', path, auth: true, async handler({ user, body }, ctx) {
      if (!user?.id) return reply({}, 401)
      const tripId = Number(body?.tripId)
      if (!Number.isSafeInteger(tripId) || tripId < 1) return reply({}, 400)
      let trip
      try { trip = await ctx.trips.getById(tripId) } catch {}
      if (!trip) return reply({ message: 'You cannot view this trip.' }, 403)
      const dates = schedule(trip, now())
      if (dates.message && path !== '/locations') return reply(dates)
      try {
        return reply(await run(body, dates, ctx.db, String(user.id), String(tripId)))
      } catch {
        return reply({ message: 'Flights could not load. Please try again.' })
      }
    } }
  }

  function valid({ from, to, adults }) {
    return place(from) && place(to) && from !== to && Number.isInteger(adults) && adults >= 1 && adults <= 9
  }

  return {
    async onLoad({ db }) {
      postgres = ['postgres', 'postgresql', 'pg'].includes(await db.engine?.())
      await db.migrate('001_home', 'CREATE TABLE IF NOT EXISTS homes (person TEXT PRIMARY KEY, origin TEXT, adults INTEGER)')
      await db.migrate('002_destination', 'CREATE TABLE IF NOT EXISTS destinations (trip TEXT PRIMARY KEY, destination TEXT)')
    },
    async exportUserData({ userId }, { db }) {
      return db.query(sql('SELECT origin, adults FROM homes WHERE person = ?'), String(userId))
    },
    async deleteUserData({ userId }, { db }) {
      await db.exec(sql('DELETE FROM homes WHERE person = ?'), String(userId))
    },
    routes: [
      route('/settings', async (_, dates, db, person, trip) => {
        const [home] = await db.query(sql('SELECT origin, adults FROM homes WHERE person = ?'), person)
        const [away] = await db.query(sql('SELECT destination FROM destinations WHERE trip = ?'), trip)
        return { ...dates, from: home?.origin, to: away?.destination, adults: home?.adults ?? 1,
          origin: display(home?.origin), destination: display(away?.destination) }
      }),
      route('/save', async (input, dates, db, person, trip) => {
        if (!valid(input)) return { message: invalid }
        await db.tx([
          { sql: sql(`INSERT INTO homes (person, origin, adults) VALUES (?, ?, ?)
              ON CONFLICT (person) DO UPDATE SET origin = excluded.origin, adults = excluded.adults`),
            args: [person, input.from, input.adults] },
          { sql: sql(`INSERT INTO destinations (trip, destination) VALUES (?, ?)
              ON CONFLICT (trip) DO UPDATE SET destination = excluded.destination`),
            args: [trip, input.to] }
        ])
        return dates
      }),
      route('/locations', ({ q }) => {
        if (typeof q !== 'string' || !q.trim() || q.length > 80) return { places: [] }
        return lookup('locations', { q: q.trim() })
      }),
      route('/fares', (input, dates) => {
        if (!valid(input) || typeof input.flexible !== 'boolean') return { message: invalid }
        const { from, to } = input
        return lookup('search', search(dates, input, now()), { ...dates, from, to }, input.refresh === true)
      })
    ]
  }
}
