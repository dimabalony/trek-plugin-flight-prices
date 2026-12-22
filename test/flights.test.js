'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { host, sample, route, exact, flex, fixture } = require('../dev/host')
const { checkFares, groups, difference, leg, savings, empty, fareAction } = require('../client/view')
const manifest = require('../trek-plugin.json')
const query = { ...route, flexible: false }
const flexible = { ...query, flexible: true }
const answer = (results, metadata) => () => Response.json({ results, metadata })

async function setup(t, options) {
  const instance = await host(options)
  t.after(instance.close)
  return instance
}

test('first visit, suggestions, second visit and a separate home for each person', async t => {
  const { invoke, calls } = await setup(t)
  assert.deepEqual(await invoke('/settings'), { start: sample.start_date, end: sample.end_date, currency: 'GBP', adults: 1 })
  assert.equal(calls.length, 0)
  assert.equal((await invoke('/locations', { q: 'Lond' })).places[0].value, 'city:LON')
  await invoke('/save', route)
  const saved = await invoke('/settings')
  assert.equal(saved.from, route.from)
  assert.equal(saved.to, route.to)
  assert.equal(saved.adults, 2)
  const other = await invoke('/settings', {}, 2)
  assert.equal(other.to, route.to)
  assert.equal(other.from, undefined)
  assert.equal(other.adults, 1)
  await invoke('/save', { from: 'airport:LHR', to: 'airport:ICN', adults: 9 }, 2)
  assert.equal((await invoke('/settings')).to, 'airport:ICN')
  const next = await invoke('/settings', { tripId: '8' })
  assert.equal(next.from, route.from)
  assert.equal(next.to, undefined)
})

test('authentication and trip membership precede storage, cache hits and searches on every route', async t => {
  const { invoke, events } = await setup(t)
  await invoke('/fares', query)
  for (const path of ['/settings', '/locations', '/save', '/fares']) {
    events.length = 0
    await assert.rejects(invoke(path, query, 0), { code: 401 })
    await assert.rejects(invoke(path, query, 3), { code: 403 })
    assert.deepEqual(events, ['trip'])
  }
})

for (const engine of ['legacy', 'sqlite', 'postgres']) {
  test(engine + ' placeholders, export and repeatable erasure leave trip and other person intact', async t => {
    const { invoke, hook, statements } = await setup(t, { engine })
    await invoke('/save', route)
    await invoke('/save', { ...route, from: 'airport:HAJ' }, 2)
    assert.deepEqual((await hook('exportUserData', 1)).map(r => ({ ...r })), [{ origin: route.from, adults: 2 }])
    await hook('deleteUserData', 1)
    await hook('deleteUserData', 1)
    assert.deepEqual(await hook('exportUserData', 1), [])
    assert.equal((await invoke('/settings')).to, route.to)
    assert.equal((await invoke('/settings', {}, 2)).from, 'airport:HAJ')
    assert.ok(statements.every(s => engine === 'postgres' ? s.includes('$1') : s.includes('?')))
  })
}

test('four grants only and the stand-in refuses missing grants', async t => {
  assert.deepEqual(manifest.permissions.slice().sort(), ['db:own', 'db:read:trips', 'hook:user-data', 'http:outbound:whentofly.io'])
  assert.deepEqual(manifest.egress, ['whentofly.io'])
  await assert.rejects(host({ permissions: [] }), /db:own/)
  const local = await setup(t, { permissions: ['db:own'] })
  await assert.rejects(local.invoke('/settings'), { code: 403 })
  assert.throws(() => local.hook('exportUserData', 1), /hook:user-data/)
  const isolated = await setup(t, { permissions: ['db:own', 'db:read:trips'] })
  assert.match((await isolated.invoke('/fares', query)).message, /not answering/)
  assert.equal(isolated.calls.length, 0)
})

test('outbound addresses and headers include only explicit public inputs', async t => {
  const secret = { note: 'private-note', title: 'private-title', server: 'private-server', id: 7001, places: ['private-place'] }
  const { invoke, calls } = await setup(t, { trip: { ...sample, ...secret } })
  await invoke('/locations', { ...secret, q: 'New York & NJ' })
  for (const args of [query, flexible])
    await invoke('/fares', { ...args, ...secret, ch: 'wrong', currency: 'EUR', earliest: '1900-01-01' })
  assert.deepEqual(calls.map(c => c.url), [
    'https://whentofly.io/locations?q=New+York+%26+NJ&ch=internal-test',
    'https://whentofly.io/search?from=city%3ALON&to=city%3ALIS&earliest=2027-03-26&latest=2027-03-29&min_days=3&max_days=3&adults=2&currency=GBP&ch=internal-test',
    'https://whentofly.io/search?from=city%3ALON&to=city%3ALIS&earliest=2027-03-23&latest=2027-04-01&min_days=2&max_days=4&adults=2&currency=GBP&ch=internal-test'
  ])
  for (const { options } of calls) {
    assert.deepEqual(options.headers, { 'User-Agent': 'trek-plugin-flight-prices/' + manifest.version })
    assert.equal(options.redirect, 'error')
    assert.equal(options.body, undefined)
    assert.ok(options.signal instanceof AbortSignal)
  }
})

test('invalid passengers and forged locations are rejected locally', async t => {
  const { invoke, calls } = await setup(t)
  for (const change of [{ adults: 0 }, { adults: 10 }, { adults: 1.5 }, { from: 'city:LON&extra' }, { to: route.from }]) {
    for (const path of ['/save', '/fares']) assert.match((await invoke(path, { ...query, ...change })).message, /Choose/)
  }
  assert.equal(calls.length, 0)
})

test('Easter in Lisbon waits for the exact price before showing savings', async t => {
  const { invoke } = await setup(t)
  const answers = []
  answers[1] = await invoke('/fares', flexible)
  assert.deepEqual(groups(answers), [[], []])
  answers[0] = await invoke('/fares', query)
  const [own, near] = groups(answers)
  assert.deepEqual([own.length, near.length], [10, 10])
  assert.equal(own[0].amount, 165.5)
  assert.equal(near[0].amount, 90)
  assert.equal(savings(near[0], own[0].amount, 'GBP'), 'Save £75.50 per adult')
  assert.ok(near.every(r => savings(r, own[0].amount, 'GBP')))
  assert.equal(savings(near[0], undefined, 'GBP'), '')
  assert.equal(difference(near[0]), 'Leaves 3 days earlier, same length')
  assert.equal(difference(near[4]), 'Leaves 2 days earlier, one day shorter')
  assert.equal(difference(near[3]), 'Leaves 3 days earlier, one day longer')
  assert.deepEqual(leg(own[0].back), ['LIS → LGW', 'Mon 29 Mar', '17:05–19:45 · Nonstop'])
  assert.deepEqual(leg(near[0].back), ['LIS → STN', 'Fri 26 Mar', '19:25–22:15 · Nonstop'])
})

test('a near match in an exact reply is flexible even if labelled exact, outside dates and lengths drop', async t => {
  const rows = [exact[0], { ...flex[0], outside_requested_window: false },
    { ...exact[0], departure_date: '2027-03-22', return_date: '2027-03-25' },
    { ...exact[0], return_date: '2027-03-31' }, { ...exact[0], return_date: null }]
  const { invoke } = await setup(t, { fetch: answer(rows) })
  const [own, near] = groups([await invoke('/fares', query)])
  assert.deepEqual(own.map(r => r.amount), [165.5])
  assert.deepEqual(near.map(r => r.amount), [90])
})

test('price alone determines order, including missing sellers and equal prices', async t => {
  const rows = [{ ...exact[1], gate: 'Direct', action_provenance: null }, { ...exact[0], gate: null, action_provenance: null },
    { ...exact[0], gate: 'Another seller', action_provenance: { monetization_status: 'none' } }]
  const { invoke } = await setup(t, { fetch: answer(rows) })
  assert.deepEqual(groups([await invoke('/fares', query)])[0].map(r => r.seller), ['Seller unknown', 'Another seller', 'Direct'])
})

test('unsafe links leave the fare visible but cannot be opened, good URLs survive intact', async t => {
  const url = 'https://whentofly.io/book/example?ch=internal-test'
  const links = ['http://whentofly.io/book/x', '//whentofly.io/book/x', 'https://whentofly.io.evil.invalid/book/x',
    'https://whentofly.io@evil.invalid/book/x', 'https://whentofly.io/book/../x', 'javascript:void(0)', url]
  const { invoke } = await setup(t, { fetch: answer(links.map(book_url => ({ ...exact[0], book_url }))) })
  assert.deepEqual((await invoke('/fares', query)).rows.map(r => r.link), links.map(link => link === url ? url : null))
})

for (const [start_date, end_date, message] of [
  [null, null, /Add start/], ['2026-12-20', '2026-12-25', /already started/],
  ['2026-11-02', '2026-11-03', /trip is over/], ['2028-02-10', '2028-02-12', /too early/],
  ['2027-03-01', '2027-03-01', /same day/]
]) {
  test('trip date message ' + message, async t => {
    const { invoke, calls } = await setup(t, { trip: { ...sample, start_date, end_date } })
    for (const path of ['/settings', '/fares']) assert.match((await invoke(path, query)).message, message)
    assert.equal(calls.length, 0)
  })
}

test('one night near today respects minimum duration and date bounds', async t => {
  const trip = { ...sample, start_date: '2026-12-23', end_date: '2026-12-24' }
  const { invoke, calls } = await setup(t, { trip, fetch: answer([]) })
  assert.deepEqual((await invoke('/fares', flexible)).rows, [])
  assert.match(calls[0].url, /earliest=2026-12-22&latest=2026-12-27&min_days=1&max_days=2/)
  assert.match(empty(false), /No flights found/)
  assert.match(empty(true), /No other flights found/)
})

test('reuse across people, refresh once per ten minutes, expiry at four hours', async t => {
  let time = Date.parse('2026-12-22')
  const { invoke, calls } = await setup(t, { now: () => time })
  const check = (refresh, id) => invoke('/fares', { ...query, refresh }, id)
  await Promise.all([check(false, 1), check(false, 2)])
  time += 3600000
  await check(false, 2)
  assert.equal(calls.length, 1)
  await check(true, 2)
  time += 599999
  assert.match((await check(true, 1)).message, /ten minutes/)
  assert.equal(calls.length, 2)
  time++
  await check(true, 1)
  time += 14400000
  await check(false, 1)
  assert.equal(calls.length, 4)
})

for (const [name, fetch, pattern] of [
  ['network', () => { throw new Error('secret') }, /not answering/],
  ['invalid answer', () => Response.json({}), /not answering/],
  ['rate limit', () => new Response('', { status: 429 }), /Too many searches at once\. Try again in a few minutes\./],
  ['daily allowance', answer([], { hints: [{ live_source: { not_made: [{ reason: 'tag_daily_limit' }] } }] }), /Too many searches today/],
  ['incomplete lookup', answer([], { failed_months: ['2027-03'] }), /still unavailable/]
]) {
  test(name + ' gives plain guidance and is not cached', async t => {
    let first = true
    const { invoke, calls } = await setup(t, { fetch: url => {
      if (!first) return fixture(url)
      first = false
      return fetch()
    } })
    const failed = await invoke('/fares', query)
    assert.match(failed.message, pattern)
    assert.doesNotMatch(failed.message, /secret/)
    assert.equal((await invoke('/fares', query)).rows.length, 10)
    assert.equal(calls.length, 2)
  })
}

test('deadline is twelve seconds for places and fares', async t => {
  const timeout = t.mock.method(AbortSignal, 'timeout')
  const { invoke } = await setup(t)
  await invoke('/locations', { q: 'Lis' })
  await invoke('/fares', query)
  assert.deepEqual(timeout.mock.calls.map(c => c.arguments), [[12000], [12000]])
})

test('a partial answer keeps the available fare and names the daily limit', async t => {
  const { invoke, calls } = await setup(t, { fetch: answer([exact[0]], { hints: [{ live_source: { retry: 'not_today' } }] }) })
  const result = await invoke('/fares', query)
  assert.equal(result.rows.length, 1)
  assert.match(result.message, /daily limit/)
  await invoke('/fares', query)
  assert.equal(calls.length, 2)
})

test('missing times and unknown return stops do not borrow the outbound schedule', async t => {
  const { invoke } = await setup(t, { fetch: answer([{ ...exact[0], return_transfers: null,
    return_departure_local: null, return_arrival_local: null, return_origin_airport: 'GMP' }]) })
  const [row] = (await invoke('/fares', query)).rows
  assert.deepEqual(leg(row.back), ['GMP → LGW', 'Mon 29 Mar', 'Stops unknown'])
})

test('preview data contains only invented booking links', () => {
  for (const row of [...exact, ...flex])
    assert.match(row.book_url, /^https:\/\/whentofly\.io\/book\/example-(exact|flex)-\d+$/)
})

test('only savings against the cheapest exact fare qualify, including exact rows in the flexible reply', async t => {
  const { invoke } = await setup(t)
  const { rows: [own] } = await invoke('/fares', query)
  const { rows: [near] } = await invoke('/fares', flexible)
  const cheaper = { ...own, amount: 99 }
  const equal = { ...near, amount: 99 }
  const dearer = { ...near, amount: 100 }
  const others = { rows: [dearer, equal, near] }
  assert.deepEqual(groups([{ rows: [own, near] }, { rows: [...others.rows, cheaper] }]), [[cheaper, own], [near]])
  assert.deepEqual(groups([{ rows: [cheaper], checking: true }, others])[1], [])
  assert.deepEqual(groups([{ rows: [] }, others])[1], [near, equal, dearer])
  assert.deepEqual(groups([{ rows: [cheaper] }, { rows: [equal, dearer] }])[1], [])
  assert.equal(empty(true, 99), 'Nothing cheaper within three days of your dates.')
})

test('use the supplied airline name even for short names, otherwise label the code', async t => {
  const { invoke } = await setup(t, { fetch: answer([exact[0],
    { ...exact[1], airline_name: 'KLM' }, { ...exact[2], airline_name: null }]) })
  assert.deepEqual((await invoke('/fares', query)).rows.map(r => r.airline), ['easyJet', 'KLM', 'Airline U2'])
})

for (const [description, kinds, verb, preposition] of [
  ['specific fare', ['kiwi_direct', 'tp_fare_bound', 'serp_direct'], 'Book', 'via'],
  ['seller search', ['kiwi_search_handoff'], 'Check', 'on'],
  ['unknown or missing kind', ['future_direct', undefined], 'Check', 'on']
]) {
  test(description + ' has matching visible and spoken actions', async t => {
    const fares = kinds.map(kind => ({ ...exact[0], action_provenance: kind && { kind, seller: 'Kiwi.com' } }))
    const { invoke } = await setup(t, { fetch: answer(fares) })
    const { rows } = await invoke('/fares', query)
    assert.equal(rows.length, kinds.length)
    for (const row of rows) {
      const action = fareAction(row, '£165.50')
      assert.equal(action.text, verb + ' ↗')
      assert.equal(action.label, verb + ' £165.50 per adult ' + preposition + ' Kiwi.com, Fri 26 Mar to Mon 29 Mar (opens a new tab)')
    }
  })
}

const hint = { refresh_hint: { suggested_delay_seconds: 5 } }
const source = retry => ({ hints: [{ live_source: { retry } }] })
const refresh = { ...query, refresh: true }

for (const [name, first, delay] of [
  ['refresh hint', answer([], hint), 5000],
  ['delay capped at ten seconds', answer([], { refresh_hint: { suggested_delay_seconds: 45 } }), 10000],
  ['live lookup', answer([], source('in_seconds')), 5000],
  ['still loading', () => new Response('', { status: 503, headers: { 'Retry-After': '3' } }), 3000]
]) {
  test(name + ' waits once in the page and reuses the same request', async t => {
    const { invoke, calls } = await setup(t, { fetch: url => calls.length === 1 ? first() : fixture(url) })
    const displayed = []
    const waits = []
    await checkFares(() => invoke('/fares', query), () => true, a => displayed.push(a), {}, ms => {
      assert.equal(calls.length, 1)
      assert.equal(displayed[0].checking, true)
      assert.equal(displayed[0].message, undefined)
      waits.push(ms)
    })
    assert.deepEqual(waits, [delay])
    assert.equal(calls.length, 2)
    assert.equal(calls[0].url, calls[1].url)
    assert.equal(displayed[1].rows[0].amount, exact[0].price.amount)
    assert.equal(displayed[1].checking, false)
    assert.equal(displayed[1].message, undefined)
  })
}

for (const reason of ['later', 'not_today']) {
  test(reason + ' prevents automatic retries even with a refresh hint', async t => {
    const { invoke, calls } = await setup(t, { fetch: answer([], { ...hint, ...source(reason) }) })
    let state
    await checkFares(() => invoke('/fares', query), () => true, a => { state = a }, {}, assert.fail)
    assert.equal(calls.length, 1)
    assert.match(state.message, reason === 'later' ? /later/ : /Too many searches today/)
  })
}

test('both groups retry once and preserve partial fares when the repeat still has no answer', async t => {
  const { invoke, calls } = await setup(t, { fetch: url => {
    const rows = url.includes('min_days=3') ? exact : flex
    return answer(calls.length <= 2 ? rows.slice(0, 1) : [], hint)()
  } })
  const shown = [[], []]
  await Promise.all([query, flexible].map((input, i) =>
    checkFares(() => invoke('/fares', input), () => true, a => shown[i].push(a), {}, () => {})))
  assert.equal(calls.length, 4)
  for (const [first, last] of shown) {
    assert.equal(first.checking, true)
    assert.equal(first.rows.length, 1)
    assert.equal(last.message, 'Some fares did not arrive. Press Check again.')
    assert.deepEqual(last.rows, first.rows)
  }
})

test('the ten minutes start after a complete refresh, never a partial response or error', async t => {
  let time = Date.parse('2026-12-22')
  const { invoke, calls } = await setup(t, { now: () => time, fetch: url => {
    time += 4000
    if (calls.length === 2) return answer([exact[1]], hint)()
    if (calls.length === 3) throw new Error()
    return fixture(url)
  } })
  const prior = await invoke('/fares', query)
  const states = []
  await checkFares(() => invoke('/fares', refresh), () => true, a => states.push(a), prior, () => {})
  assert.deepEqual(states[0].rows, prior.rows)
  assert.deepEqual(states[1].rows, prior.rows)
  assert.match(states[1].message, /not answering/)
  assert.equal((await invoke('/fares', refresh)).message, undefined)
  assert.equal(calls.length, 4)
  time += 599999
  const blocked = await invoke('/fares', refresh)
  assert.match(blocked.message, /ten minutes/)
  assert.deepEqual(blocked.rows, prior.rows)
  time++
  await invoke('/fares', refresh)
  assert.equal(calls.length, 5)
})

test('changing the search during the delay cancels the old retry', async t => {
  const { invoke, calls } = await setup(t, { fetch: answer([], hint) })
  let active = true
  await checkFares(() => invoke('/fares', query), () => active, () => {}, {}, () => { active = false })
  assert.equal(calls.length, 1)
})

test('a repeat that still lacks fares asks for a manual check, even without a new timer', async t => {
  const { invoke, calls } = await setup(t, { fetch: () =>
    calls.length === 1 ? answer([exact[0]], hint)() : answer([], source('later'))() })
  let result
  await checkFares(() => invoke('/fares', refresh), () => true, a => { result = a }, {}, () => {})
  assert.equal(result.message, 'Some fares did not arrive. Press Check again.')
  assert.equal(result.rows[0].amount, exact[0].price.amount)
  await invoke('/fares', refresh)
  assert.equal(calls.length, 3)
})

test('an already visible saving remains while the exact comparison refreshes', async t => {
  const { invoke } = await setup(t)
  const own = await invoke('/fares', query)
  const near = await invoke('/fares', flexible)
  const old = groups([own, near])[1]
  assert.deepEqual(groups([{ ...own, checking: true }, { rows: [] }], old)[1], old)
})
