'use strict'

// Replaces server/index.js in the package that dev/trek-check.js installs. Place requests
// are real. Fares come from recorded.json when it is there, otherwise at most four
// searches go out and the last answers are repeated.
const { definePlugin } = require('trek-plugin-sdk')
const flights = require('./flights')

let recorded
try { recorded = require('./recorded.json') } catch {}
const answers = new Map()
let searches = 0

async function fares(url, options) {
  const { pathname, searchParams: params } = new URL(url)
  if (pathname !== '/search') return fetch(url, options)
  if (recorded) return Response.json({ results: params.get('min_days') === params.get('max_days') ? recorded.exact : recorded.flex })
  const last = answers.get(url)
  if (last && (searches >= 4 || !last.retry)) return new Response(last.body, last)
  if (searches >= 4) throw new Error('Search limit reached')
  searches++
  const response = await fetch(url, options)
  const body = await response.text()
  const answer = { body, status: response.status,
    headers: { 'Retry-After': response.headers.get('Retry-After') ?? '5' },
    retry: response.status === 503 || /"refresh_hint":\s*\{|"in_seconds"/.test(body) }
  answers.set(url, answer)
  return new Response(body, answer)
}

module.exports = definePlugin(flights({ channel: 'internal-test', fetch: fares }))
