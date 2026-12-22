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

function groups(answers) {
  const fares = new Map()
  for (const { rows } of answers.filter(Boolean)) {
    for (const row of rows || []) {
      const { link, ...details } = row
      const key = JSON.stringify(details)
      if (!fares.has(key) || (!fares.get(key).link && link)) fares.set(key, row)
    }
  }
  const sorted = [...fares.values()].sort((a, b) => a.amount - b.amount)
  return [sorted.filter(r => !r.shift && !r.length), sorted.filter(r => r.shift || r.length)]
}

function savings(row, best, currency) {
  return row.amount < best ? 'Save ' + amount(best - row.amount, currency) + ' per adult' : ''
}

function empty(flexible) {
  return flexible ? 'No other flights found within three days. Try another airport.' :
    'No flights found on your dates. Try another airport or change your trip dates.'
}

if (typeof module !== 'undefined') module.exports = { groups, leg, difference, savings, amount, empty }
