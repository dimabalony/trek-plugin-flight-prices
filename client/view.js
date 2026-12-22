'use strict'

function dateLabel(day, year = false) {
  return new Date(day).toLocaleDateString('en-GB', {
    timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric', year: year ? 'numeric' : undefined
  }).replace(',', '')
}

function amount(value, currency) {
  const rounded = Number(value.toFixed(3))
  return new Intl.NumberFormat('en-GB', { style: 'currency', currency,
    minimumFractionDigits: Number.isInteger(rounded) ? 0 : 2, maximumFractionDigits: 3 }).format(rounded)
}

function fareAction(row, price) {
  const verb = row.opensFare ? 'Book' : 'Check'
  const seller = (row.opensFare ? 'via ' : 'on ') + row.seller
  const dates = dateLabel(row.out[0]) + ' to ' + dateLabel(row.back[0])
  return { text: verb + ' ↗', label: `${verb} ${price} per adult ${seller}, ${dates} (opens a new tab)` }
}

function difference({ shift, length }) {
  const days = Math.abs(shift)
  const leave = days ? `Leaves ${days} day${days === 1 ? '' : 's'} ${shift < 0 ? 'earlier' : 'later'}` : 'Same departure'
  return leave + (length ? `, one day ${length < 0 ? 'shorter' : 'longer'}` : ', same length')
}

function leg([day, from, to, depart, arrive, stops]) {
  const count = stops == null ? 'Stops unknown' : stops === 0 ? 'Nonstop' : stops === 1 ? '1 stop' : stops + ' stops'
  const later = arrive && arrive.slice(0, 10) !== day ? ' (' + dateLabel(arrive.slice(0, 10)) + ')' : ''
  const times = [depart?.slice(11, 16), arrive?.slice(11, 16)].filter(Boolean)
  const clock = !times.length ? '' : (depart ? '' : 'Arrives ') + times.join('–') + later + ' · '
  return [`${from || '?'} → ${to || '?'}`, dateLabel(day), clock + count]
}

function uniqueRows(rows) {
  const fares = new Map()
  for (const row of rows) {
    const { link, ...details } = row
    const key = JSON.stringify(details)
    if (!fares.has(key) || (!fares.get(key).link && link)) fares.set(key, row)
  }
  return [...fares.values()].sort((a, b) => a.amount - b.amount)
}

function groups(answers, previousNear = []) {
  const sorted = uniqueRows(answers.flatMap(a => a?.rows || []))
  const own = sorted.filter(r => !r.shift && !r.length)
  const best = own[0]?.amount ?? Infinity
  const near = !answers[0] || answers[0].checking ? previousNear : sorted.filter(r => r.shift || r.length)
  return [own, near.filter(r => r.amount < best)]
}

async function checkFares(read, current, show, prior = {}, wait = ms => new Promise(resolve => setTimeout(resolve, ms))) {
  let rows = prior.rows || []
  let checked = prior.checked
  for (let attempt = 0; attempt < 2; attempt++) {
    const answer = await read()
    if (!current()) return
    const incomplete = answer.retryAfter != null
    const checking = incomplete && attempt === 0
    if (!incomplete && !answer.message) rows = answer.rows
    else if (answer.rows?.length) rows = uniqueRows([...answer.rows, ...rows])
    if (answer.checked && (answer.rows?.length || !rows.length)) checked = answer.checked
    const message = attempt && (incomplete || answer.partial) ? 'Some fares did not arrive. Press Check again.' : answer.message
    show({ rows, checked, checking, message })
    if (!checking) return
    const seconds = Number.isFinite(answer.retryAfter) ? answer.retryAfter : 5
    await wait(Math.min(10, Math.max(0, seconds)) * 1000)
    if (!current()) return
  }
}

function savings(row, best, currency) {
  return row.amount < best ? 'Save ' + amount(best - row.amount, currency) + ' per adult' : ''
}

function empty(flexible, best) {
  if (flexible && best != null) return 'Nothing cheaper within three days of your dates.'
  return flexible ? 'No other flights found within three days. Try another airport.' :
    'No flights found on your dates. Try another airport or change your trip dates.'
}

if (typeof module !== 'undefined') module.exports = { checkFares, groups, leg, difference, savings, amount, empty, fareAction }
