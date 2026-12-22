'use strict'

// Run with node dev/preview.js. All external responses are offline recordings.
const http = require('node:http')
const fs = require('node:fs')
const { join } = require('node:path')
const { host, fixture, route } = require('./host')

async function demo(mode) {
  let cold = mode === 'cold'
  const server = await host({ fetch(url) {
    const { pathname, searchParams } = new URL(url)
    if (pathname === '/search' && (mode === 'empty' || searchParams.get('from') !== route.from ||
        searchParams.get('to') !== route.to)) return Response.json({ results: [] })
    if (cold && pathname === '/search' && searchParams.get('min_days') === '3') {
      cold = false
      return Response.json({ results: [], metadata: { refresh_hint: { suggested_delay_seconds: 5 } } })
    }
    return fixture(url)
  } })
  if (mode !== 'first') {
    for (const q of ['London', 'Lisbon']) await server.invoke('/locations', { q })
    await server.invoke('/save', route)
  }
  return server
}

const bridge = `<style>${fs.readFileSync(join(__dirname, 'preview.css'), 'utf8')}</style>
<script>
const options = new URLSearchParams(location.search)
document.documentElement.classList.toggle('dark', options.has('dark'))
window.trek = {
  onContext: callback => callback({tripId:'7',userId:'1'}),
  openExternal: () => { throw new Error('Links are disabled in this preview') },
  async invoke(path, {method, body}) {
    const response = await fetch('/api' + path + location.search, {
      method, headers: {'Content-Type':'application/json'}, body: JSON.stringify(body)
    })
    if (!response.ok) throw new Error('Preview request failed')
    return response.json()
  }
}
</script>`

const demos = new Map()
const app = http.createServer(async (req, res) => {
  try {
    const { pathname, searchParams } = new URL(req.url, 'http://localhost')
    const mode = ['first', 'empty', 'cold'].find(key => searchParams.has(key)) || 'sample'
    if (pathname.startsWith('/api/') && req.method === 'POST') {
      if (!demos.has(mode)) demos.set(mode, demo(mode))
      const instance = await demos.get(mode)
      let body = ''
      for await (const chunk of req) body += chunk
      const result = await instance.invoke(pathname.slice(4), JSON.parse(body))
      res.setHeader('Content-Type', 'application/json')
      return res.end(JSON.stringify(result))
    }
    const type = { '/': 'text/html', '/flights.css': 'text/css', '/page.js': 'text/javascript',
      '/view.js': 'text/javascript' }[pathname]
    if (!type) return res.writeHead(404).end()
    res.setHeader('Content-Type', type + '; charset=utf-8')
    const file = join(__dirname, '../client', pathname === '/' ? 'index.html' : pathname)
    res.end(fs.readFileSync(file, 'utf8').replace('<!-- trek:ui -->', bridge))
  } catch {
    res.writeHead(400).end()
  }
})
app.listen(0, '127.0.0.1', () => console.log(process.pid, `http://127.0.0.1:${app.address().port}/`))
