'use strict'

// node dev/trek-package.js <folder> [live] copies the plugin for a check inside TREK.
const { cpSync, readFileSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')

const [, , folder, fares] = process.argv
const root = join(__dirname, '..')
for (const name of ['client', 'server', 'trek-plugin.json', 'package.json', 'README.md', 'LICENSE'])
  cpSync(join(root, name), join(folder, name), { recursive: true })
cpSync(join(__dirname, 'trek-server.js'), join(folder, 'server', 'index.js'))
if (fares !== 'live') {
  const read = name => readFileSync(join(__dirname, name + '.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line))
  writeFileSync(join(folder, 'server', 'recorded.json'), JSON.stringify({ exact: read('exact'), flex: read('flex') }))
}
