'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { host, sample, route, exact, flex, fixture } = require('../dev/host')
const { groups, difference, leg, savings, empty } = require('../client/view')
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
  assert.deepEqual(await invoke('/settings'), { start: sample.start_date, end: sample.end_date, currency: 'SGD', adults: 1 })
  assert.equal(calls.length, 0)
  assert.equal((await invoke('/locations', { q: 'Sing' })).places[0].value, 'city:SIN')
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
    'https://whentofly.io/search?from=city%3ASIN&to=city%3ASEL&earliest=2027-02-17&latest=2027-02-24&min_days=7&max_days=7&adults=2&currency=SGD&ch=internal-test',
    'https://whentofly.io/search?from=city%3ASIN&to=city%3ASEL&earliest=2027-02-14&latest=2027-02-27&min_days=6&max_days=8&adults=2&currency=SGD&ch=internal-test'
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
  for (const change of [{ adults: 0 }, { adults: 10 }, { adults: 1.5 }, { from: 'city:SIN&extra' }, { to: route.from }]) {
    for (const path of ['/save', '/fares']) assert.match((await invoke(path, { ...query, ...change })).message, /Choose/)
  }
  assert.equal(calls.length, 0)
})

test('flexible reply can arrive first, then exact options merge without duplicates', async t => {
  const { invoke } = await setup(t)
  const answers = []
  answers[1] = await invoke('/fares', flexible)
  assert.deepEqual(groups(answers).map(rows => rows.length), [2, 8])
  answers[0] = await invoke('/fares', query)
  const [own, near] = groups(answers)
  assert.deepEqual([own.length, near.length], [10, 8])
  assert.equal(own[0].amount, 411.5)
  assert.equal(near[0].amount, 403)
  assert.equal(savings(near[0], own[0].amount, 'SGD').replace(/\s/g, ' '), 'Save SGD 8.50 per adult')
  assert.equal(savings(near[1], own[0].amount, 'SGD'), '')
  assert.equal(savings(near[0], undefined, 'SGD'), '')
  assert.equal(difference(near[0]), 'Leaves 2 days earlier, same length')
  assert.equal(difference(near[1]), 'Leaves 1 day later, one day shorter')
  assert.equal(difference(near[2]), 'Leaves 2 days earlier, one day longer')
  assert.deepEqual(leg(own[0].back), ['ICN → SIN', 'Wed 24 Feb', '18:10–00:10 (Thu 25 Feb) · Nonstop'])
})

test('a near match in an exact reply is flexible even if labelled exact, outside dates and lengths drop', async t => {
  const rows = [exact[0], { ...flex[0], outside_requested_window: false },
    { ...exact[0], departure_date: '2027-02-13', return_date: '2027-02-20' },
    { ...exact[0], return_date: '2027-02-26' }, { ...exact[0], return_date: null }]
  const { invoke } = await setup(t, { fetch: answer(rows) })
  const [own, near] = groups([await invoke('/fares', query)])
  assert.deepEqual(own.map(r => r.amount), [411.5])
  assert.deepEqual(near.map(r => r.amount), [403])
})

test('price alone determines order, including missing sellers and equal prices', async t => {
  const rows = [{ ...exact[1], gate: 'Direct' }, { ...exact[0], gate: null },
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
  ['rate limit', () => new Response('', { status: 429 }), /Too many searches today/],
  ['daily allowance', answer([], { hints: [{ live_source: { not_made: [{ reason: 'tag_daily_limit' }] } }] }), /Too many searches today/],
  ['incomplete lookup', answer([], { refresh_hint: { pending: ['fares'] } }), /still unavailable/]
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
  await invoke('/locations', { q: 'Seo' })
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
  assert.deepEqual(leg(row.back), ['GMP → SIN', 'Wed 24 Feb', 'Stops unknown'])
})

test('preview data contains only invented booking links', () => {
  for (const row of [...exact, ...flex])
    assert.match(row.book_url, /^https:\/\/whentofly\.io\/book\/example-(exact2|flex)-\d+$/)
})
