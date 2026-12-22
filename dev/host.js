'use strict'

const { DatabaseSync } = require('node:sqlite')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const manifest = require('../trek-plugin.json')
const flights = require('../server/flights')
const places = require('./places.json').results

const sample = { title: 'Easter in Lisbon', start_date: '2027-03-26', end_date: '2027-03-29', currency: 'GBP' }
const route = { tripId: '7', from: 'city:LON', to: 'city:LIS', adults: 2 }
const read = name => readFileSync(join(__dirname, name + '.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line))
const exact = read('exact')
const flex = read('flex')

function fixture(url) {
  const { pathname, searchParams: params } = new URL(url)
  if (pathname === '/locations') {
    const q = params.get('q').toLowerCase()
    return Response.json({ results: places.filter(p => p.label.toLowerCase().includes(q)) })
  }
  if (pathname !== '/search') throw new Error('Unexpected path')
  return Response.json({ results: params.get('min_days') === '3' ? exact : flex })
}

async function host({ trip = sample, engine = 'sqlite', fetch = fixture, permissions = manifest.permissions,
  now = () => Date.parse('2026-12-22T13:44:10Z') } = {}) {
  const calls = [], events = [], statements = []
  const sqlite = new DatabaseSync(':memory:')
  function check(permission) {
    if (!permissions.includes(permission)) throw new Error('Missing ' + permission)
  }
  function statement(sql, method, args) {
    check('db:own')
    events.push('db')
    statements.push(sql)
    if (engine === 'postgres') {
      let i = 0
      if (sql.includes('?')) throw new Error('SQLite placeholder')
      sql = sql.replace(/\$(\d+)/g, (_, n) => {
        if (Number(n) !== ++i) throw new Error('Unexpected parameter')
        return '?'
      })
      if (i !== args.length) throw new Error('Missing parameter')
    }
    return sqlite.prepare(sql)[method](...args)
  }
  const db = {
    engine: engine === 'legacy' ? undefined : async () => { check('db:own'); return engine },
    migrate: async (_, sql) => { check('db:own'); sqlite.exec(sql) },
    exec: async (sql, ...args) => statement(sql, 'run', args),
    query: async (sql, ...args) => statement(sql, 'all', args),
    async tx(ops) {
      sqlite.exec('BEGIN')
      try {
        for (const { sql, args } of ops) await db.exec(sql, ...args)
        sqlite.exec('COMMIT')
      } catch (error) {
        sqlite.exec('ROLLBACK')
        throw error
      }
    }
  }
  const plugin = flights({ channel: 'internal-test', now, async fetch(url, options) {
    const address = new URL(url)
    check('http:outbound:' + address.host)
    if (address.protocol !== 'https:' || !manifest.egress.includes(address.host) ||
        address.searchParams.get('ch') !== 'internal-test') throw new Error('Unapproved request')
    events.push('fetch')
    calls.push({ url, options })
    return fetch(url, options)
  } })
  await plugin.onLoad({ db })
  async function invoke(path, input = {}, id = 1) {
    const route = plugin.routes.find(r => r.path === path && r.method === 'POST' && r.auth)
    const ctx = { db, trips: { async getById(tripId) {
      events.push('trip')
      check('db:read:trips')
      if (![1, 2].includes(id) || ![7, 8].includes(tripId)) throw new Error('Denied')
      return trip
    } } }
    const user = id && { id, username: 'private-user' }
    const response = await route.handler({ user, body: { tripId: '7', ...input } }, ctx)
    if (response.status !== 200) throw Object.assign(new Error('Request refused'), { code: response.status })
    return JSON.parse(response.body)
  }
  function hook(name, userId) {
    check('hook:user-data')
    return plugin[name]({ userId }, { db })
  }
  return { calls, events, statements, invoke, hook, close: () => sqlite.close() }
}

module.exports = { host, sample, route, exact, flex, fixture }
