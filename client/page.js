'use strict'

const byId = id => document.getElementById(id)
const form = document.querySelector('form')
const statusLine = byId('status')
const refresh = byId('refresh')
const adults = byId('adults')
for (let n = 1; n <= 9; n++) adults.add(new Option(n, n))
let tripId, person, revision = 0
let lastSearch

function element(tag, text, classes = '') {
  const node = document.createElement(tag)
  node.className = classes
  node.textContent = text
  return node
}

async function call(path, data) {
  try { return await trek.invoke('/' + path, { method: 'POST', body: { tripId, ...data } }) }
  catch (error) {
    if ([401, 403].includes(Number(error.code))) {
      revision++
      lastSearch = null
      form.hidden = byId('results').hidden = true
      statusLine.textContent = 'You cannot view this trip.'
    }
    return { message: 'Flights could not load. Please try again.' }
  }
}

function suggest(input, list) {
  let timer, request = 0, index, choices
  input.setAttribute('role', 'combobox')
  input.setAttribute('aria-controls', list.id)
  input.setAttribute('aria-autocomplete', 'list')
  function close() {
    clearTimeout(timer)
    request++
    list.hidden = true
    input.setAttribute('aria-expanded', 'false')
    input.removeAttribute('aria-activedescendant')
  }
  function set(value, display) {
    close()
    input.value = display || (value ? value.slice(-3) + (value.startsWith('city:') ? ' (all airports)' : '') : '')
    input.dataset.place = value || ''
    input.setCustomValidity('')
    statusLine.textContent = ''
  }
  function select(i) {
    set(choices[i].value, choices[i].display)
  }
  input.onblur = close
  input.oninput = () => {
    close()
    const seq = request
    input.dataset.place = ''
    input.setCustomValidity('Choose a city or airport from the suggestions.')
    statusLine.textContent = ''
    if (!input.value.trim()) return
    timer = setTimeout(async () => {
      const response = await call('locations', { q: input.value })
      if (request !== seq) return
      choices = response.places
      if (!choices?.length) {
        statusLine.textContent = response.message || 'No places found. Try a city or airport code.'
        return
      }
      list.replaceChildren(...choices.map((p, i) => {
        const item = element('div', p.label)
        item.id = list.id + i
        item.setAttribute('role', 'option')
        item.onmousedown = e => e.preventDefault()
        item.onclick = () => select(i)
        return item
      }))
      list.hidden = false
      input.setAttribute('aria-expanded', 'true')
      index = -1
    }, 280)
  }
  input.onkeydown = e => {
    if (list.hidden) return
    if (e.key === 'Escape') return close()
    if (!['ArrowDown', 'ArrowUp', 'Enter'].includes(e.key)) return
    e.preventDefault()
    if (e.key === 'Enter') return select(Math.max(0, index))
    list.children[index]?.removeAttribute('aria-selected')
    index = e.key === 'ArrowDown' ? (index + 1) % choices.length : index <= 0 ? choices.length - 1 : index - 1
    const active = list.children[index]
    active.setAttribute('aria-selected', 'true')
    input.setAttribute('aria-activedescendant', active.id)
    active.scrollIntoView({ block: 'nearest' })
  }
  return set
}

const setFrom = suggest(byId('from'), byId('origins'))
const setTo = suggest(byId('to'), byId('destinations'))

function block(title, ...lines) {
  const box = element('div', '')
  box.append(element('strong', title), ...lines.map(line => element('small', line, 'trek-muted')))
  return box
}

function card(row, best, currency) {
  const item = element('article', '', 'trek-card')
  if (row.length || row.shift) {
    const change = element('div', difference(row), 'difference')
    const saving = savings(row, best, currency)
    if (saving) change.prepend(element('span', saving, 'trek-chip trek-chip--success'))
    item.append(change)
  }
  const carrier = block(row.airline, 'Via ' + row.seller)
  carrier.className = 'carrier'
  const offer = element('div', '', 'offer')
  const price = amount(row.amount, currency)
  const book = element('button', row.link ? 'Book ↗' : 'Link unavailable', 'trek-btn trek-btn--primary')
  book.disabled = !row.link
  if (row.link) {
    book.setAttribute('aria-label', `Book ${price} per adult via ${row.seller}, ${dateLabel(row.out[0])} to ${dateLabel(row.back[0])} (opens a new tab)`)
    book.onclick = () => trek.openExternal(row.link)
  }
  offer.append(block(price, 'Round trip per adult'), book)
  item.append(block(...leg(row.out)), block(...leg(row.back)), carrier, offer)
  return item
}

function render(state) {
  const { answers, expanded, currency, previousNear } = state
  const sections = groups(answers, previousNear)
  const best = sections[0][0]?.amount
  const announcements = []
  sections.forEach((rows, i) => {
    const area = byId(i ? 'flex' : 'exact')
    const checking = answers[i].checking || answers[0].checking
    const notice = checking ? 'Checking fares…' : answers[i].message
    const active = area.contains(document.activeElement) ? document.activeElement : null
    const label = active?.getAttribute('aria-label')
    area.replaceChildren()
    announcements.push(area.previousElementSibling.textContent)
    if (notice || !rows.length) {
      const message = notice || empty(i, best)
      area.append(element('p', message, 'trek-muted'))
      announcements.push(message)
    }
    if (rows.length) announcements.push(rows.length + ' flights from ' + amount(rows[0].amount, currency) + ' per adult.')
    const visible = expanded[i] ? rows : rows.slice(0, 2)
    area.append(...visible.map(row => card(row, best, currency)))
    if (rows.length > 2) {
      const more = element('button', expanded[i] ? 'Show fewer flights' : `Show ${rows.length - 2} more flights`,
        'trek-btn trek-btn--ghost more')
      more.setAttribute('aria-expanded', String(!!expanded[i]))
      more.onclick = () => {
        expanded[i] = !expanded[i]
        render(state)
        area.querySelector(expanded[i] ? 'article:nth-of-type(3) button' : '.more').focus()
      }
      area.append(more)
    }
    if (active) {
      const replacement = label ? [...area.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === label)
        : area.querySelector('.more')
      replacement?.focus({ preventScroll: true })
    }
  })
  byId('summary').textContent = announcements.join(' ')
  const stamps = answers.map(a => a?.checked && new Date(a.checked).toLocaleString('en-GB',
    { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }))
  byId('checked').textContent = stamps.filter(Boolean).length ? 'Checked ' + [...new Set(stamps.filter(Boolean))].join(' and ') : ''
  refresh.disabled = answers.some(a => a.checking)
}

function showDates({ start, end, currency }) {
  byId('dates').textContent = dateLabel(start) + ' – ' + dateLabel(end, true) + ' · ' + currency
}

async function search(again, save, initial) {
  const version = ++revision
  const params = { from: byId('from').dataset.place, to: byId('to').dataset.place, adults: Number(adults.value) }
  refresh.disabled = true
  statusLine.textContent = 'Checking your trip…'
  const settings = initial || await call(save ? 'save' : 'settings', params)
  if (version !== revision) return
  statusLine.textContent = settings.message || ''
  if (settings.message) {
    refresh.disabled = false
    return
  }
  showDates(settings)
  const key = JSON.stringify([tripId, person, settings.start, settings.end, settings.currency, params])
  const prior = lastSearch?.key === key ? lastSearch : null
  const answers = [0, 1].map(i => ({ ...prior?.answers[i], checking: true }))
  const state = { answers, key, currency: settings.currency, expanded: prior?.expanded || [],
    previousNear: prior ? groups(prior.answers)[1] : [] }
  lastSearch = state
  byId('results').hidden = false
  render(state)
  for (const i of [0, 1]) {
    const read = () => call('fares', { ...params, flexible: !!i, refresh: again })
    checkFares(read, () => version === revision, answer => {
      answers[i] = answer
      render(state)
    }, answers[i])
  }
}

form.oninput = () => {
  revision++
  byId('results').hidden = true
}
form.onsubmit = e => { e.preventDefault(); search(false, true) }
refresh.onclick = () => search(true, false)

trek.onContext(async ctx => {
  if (tripId === ctx.tripId && person === ctx.userId && tripId) return
  tripId = ctx.tripId
  person = ctx.userId
  lastSearch = null
  const version = ++revision
  byId('dates').textContent = ''
  form.hidden = byId('results').hidden = true
  setFrom()
  setTo()
  byId('summary').textContent = ''
  statusLine.textContent = 'Loading your trip…'
  const settings = await call('settings')
  if (version !== revision) return
  if (settings.message) { statusLine.textContent = settings.message; return }
  showDates(settings)
  setFrom(settings.from, settings.origin)
  setTo(settings.to, settings.destination)
  adults.value = settings.adults
  form.hidden = false
  if (settings.from && settings.to) search(false, false, settings)
  else statusLine.textContent = 'Choose where to fly from and to. Your home airport is private. Everyone on this trip shares the destination.'
})
