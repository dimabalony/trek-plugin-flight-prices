'use strict'

// Opens the plugin in a running TREK, see .github/workflows/trek.yml.
// It reads the address behind each booking button but never opens one.
const assert = require('node:assert/strict')
const { mkdirSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const { chromium } = require('playwright-core')

const { TREK_URL: base = 'http://localhost:3000', TREK_EMAIL: email, TREK_PASSWORD: password,
  TREK_PLUGIN: plugin, TREK_OUTPUT: output = 'trek-check' } = process.env
const trip = { title: 'Easter in Lisbon', start_date: '2027-03-26', end_date: '2027-03-29', currency: 'GBP' }
const report = { steps: [], failed: [], console: [], failedResponses: [] }
mkdirSync(output, { recursive: true })

async function shot(page, name) {
  await page.mouse.move(1, 1)
  await page.waitForTimeout(500)
  await page.screenshot({ path: join(output, name + '.png') })
}

const save = () => writeFileSync(join(output, 'report.json'), JSON.stringify(report, null, 2))

// A failed step is reported and the next one still runs, so that one run shows every problem.
async function step(page, name, run) {
  try {
    const result = await run()
    report.steps.push(result === undefined ? name : { [name]: result })
    console.log('ok', name, result === undefined ? '' : JSON.stringify(result))
    return result
  } catch (error) {
    const number = report.failed.push({ name, message: error.message, address: page.url() })
    console.log('FAILED', name, error.message)
    await shot(page, 'failed-' + number).catch(() => {})
    const text = (await page.locator('body').ariaSnapshot().catch(() => '')).replaceAll(password, '…')
    writeFileSync(join(output, 'failed-' + number + '.txt'), text)
  } finally {
    save()
  }
}

function watch(page) {
  page.on('console', message => {
    if (message.type() === 'error') report.console.push({ text: message.text(), from: message.location().url })
  })
  page.on('pageerror', error => report.console.push({ text: String(error) }))
  page.on('response', response => {
    if (response.status() >= 400) report.failedResponses.push(response.status() + ' ' + response.url().split('?')[0])
  })
}

const appears = (locator, timeout = 3000) => locator.first().waitFor({ timeout }).then(() => true, () => false)

// TREK greets new accounts with notices that cover the page.
async function closeNotices(page) {
  const dialog = page.locator('[role=dialog], [aria-modal=true]').filter({ visible: true })
  for (let i = 0; i < 12 && await appears(dialog, i ? 700 : 2500); i++) {
    const close = dialog.last().getByRole('button', { name: /^(close|dismiss|got it|ok|skip|not now|later|done|finish|next|continue)/i })
    if (await close.count()) await close.first().click({ timeout: 2000 }).catch(() => {})
    else await page.keyboard.press('Escape')
    await page.waitForTimeout(400)
  }
}

const content = page => page.frameLocator('iframe[src*="/plugin-frame/flight-prices"]')

async function openTab(page, phone) {
  const tab = () => page.getByRole('tab', { name: 'Flights', exact: true })
    .or(page.getByRole('button', { name: 'Flights', exact: true })).filter({ visible: true }).first()
  if (await appears(content(page).locator('form'), 2500)) return
  if (phone && !await appears(tab(), 1500)) await page.getByRole('button', { name: 'More', exact: true }).last().click()
  await tab().click()
  await content(page).locator('form').waitFor()
}

async function choose(page, field, list, text, label) {
  await content(page).locator(field).pressSequentially(text, { delay: 30 })
  await content(page).locator(list + ' [role=option]').filter({ hasText: label }).first().click()
}

async function results(page) {
  const frame = content(page)
  await frame.locator('#results').waitFor()
  await frame.getByText('Checking fares…').first().waitFor({ state: 'hidden', timeout: 60000 })
  const read = async name => ({ flights: await frame.locator(name + ' article').count(),
    text: (await frame.locator(name).innerText()).split('\n').filter(line => line.trim()).slice(0, 14) })
  const [exact, near] = [await read('#exact'), await read('#flex')]
  assert.ok(exact.text.length && near.text.length, 'Each group shows flights or says why there are none')
  return { status: await frame.locator('#status').innerText(), exact, near, checked: await frame.locator('#checked').innerText() }
}

async function choices(page) {
  const frame = content(page)
  const [from, to, adults] = await Promise.all(['#from', '#to', '#adults'].map(field => frame.locator(field).inputValue()))
  assert.deepEqual({ from, to, adults }, { from: 'London (LON)', to: 'Lisbon (LIS)', adults: '2' })
  return { from, to, adults }
}

async function main() {
  const browser = await chromium.launch({ channel: 'chrome' })
  const settings = { baseURL: base, locale: 'en-GB', timezoneId: 'Europe/London' }
  const desktop = await browser.newContext({ ...settings, viewport: { width: 1600, height: 900 } })
  desktop.setDefaultTimeout(10000)
  await desktop.route('https://whentofly.io/**', route => route.abort())
  const page = await desktop.newPage()
  watch(page)

  await step(page, 'sign in and set the first password', async () => {
    await page.goto('/login')
    await page.locator('input[type=email], input[name=email]').first().fill(email)
    await page.locator('input[type=password]').first().fill(password)
    await page.locator('button[type=submit]').first().click()
    const fresh = page.locator('input[type=password]')
    await fresh.nth(1).waitFor()
    for (const field of await fresh.all()) await field.fill(password + '-Changed1')
    await page.locator('button[type=submit]').first().click()
    await page.waitForURL(address => !address.pathname.startsWith('/login'))
    await closeNotices(page)
    await shot(page, 'step-dashboard')
  })

  await step(page, 'install the package', async () => {
    await page.goto('/admin')
    await closeNotices(page)
    await page.getByRole('button', { name: 'Plugins', exact: true }).or(page.getByRole('link', { name: 'Plugins', exact: true }))
      .or(page.getByRole('tab', { name: 'Plugins', exact: true })).first().click()
    await page.getByText('Runtime on').first().waitFor()
    const file = page.locator('input[type=file]')
    if (await file.count()) await file.first().setInputFiles(plugin)
    else {
      const chooser = page.waitForEvent('filechooser')
      await page.getByRole('button', { name: /upload plugin/i }).or(page.getByTitle(/upload plugin/i)).first().click()
      await (await chooser).setFiles(plugin)
    }
    await page.getByText('Sideloaded').first().waitFor()
    await shot(page, 'step-installed')
  })

  await step(page, 'turn it on, which grants its permissions', async () => {
    await page.getByRole('switch').or(page.getByRole('button', { name: /enable plugin/i })).first().click()
    await page.getByText('Active', { exact: true }).first().waitFor()
    await shot(page, 'step-enabled')
    const shown = ['Reads your trips', 'whentofly.io']
    for (const text of shown) await page.getByText(text, { exact: true }).first().waitFor()
    return shown
  })

  const id = await step(page, 'create the trip', async () => {
    const reply = await page.evaluate(async body => {
      const response = await fetch('/api/trips', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
      return { status: response.status, body: await response.text() }
    }, trip)
    assert.ok(reply.status < 300, reply.status + ' ' + reply.body.slice(0, 500))
    const created = JSON.parse(reply.body)
    return (created.trip || created).id
  })

  await step(page, 'open the tab for the first time', async () => {
    await page.goto('/trips/' + id)
    await closeNotices(page)
    await openTab(page)
    await content(page).getByText('Choose where to fly from and to.').waitFor()
    await page.waitForTimeout(1000)
    await shot(page, 'first-visit')
    return page.locator('iframe[src*="/plugin-frame/"]').first().evaluate(frame => ({ sandbox: frame.getAttribute('sandbox'), height: frame.clientHeight }))
  })

  await step(page, 'search from London', async () => {
    await choose(page, '#from', '#origins', 'London', 'London (all airports) — LON')
    await choose(page, '#to', '#destinations', 'Lisbon', 'Lisbon (all airports) — LIS')
    await content(page).locator('#adults').selectOption('2')
    await shot(page, 'step-form')
    await content(page).getByRole('button', { name: 'Find flights' }).click()
    const found = await results(page)
    await shot(page, 'desktop')
    return found
  })

  await step(page, 'read the address behind every booking button', async () => {
    const frame = page.frames().find(f => f.url().includes('/plugin-frame/flight-prices'))
    const { addresses, disabled } = await frame.evaluate(() => {
      const addresses = [], open = window.trek.openExternal
      window.trek.openExternal = address => { addresses.push(address) }
      document.querySelectorAll('.more').forEach(more => more.click())
      const buttons = [...document.querySelectorAll('.offer button')]
      buttons.forEach(button => button.click())
      document.querySelectorAll('.more').forEach(more => more.click())
      window.trek.openExternal = open
      return { addresses, disabled: buttons.filter(button => button.disabled).length }
    })
    assert.ok(addresses.every(address => address.startsWith('https://whentofly.io/book/')), 'Unexpected address')
    assert.equal(desktop.pages().length, 1)
    return { buttons: addresses.length, disabled, begins: 'https://whentofly.io/book/' }
  })

  await step(page, 'keep the choices after a reload', async () => {
    await page.reload()
    await closeNotices(page)
    await openTab(page)
    const found = await results(page)
    return { ...await choices(page), flights: [found.exact.flights, found.near.flights] }
  })

  await step(page, 'dark', async () => {
    const theme = page.getByRole('button', { name: /dark|light|theme|colou?r mode/i }).or(page.getByTitle(/dark|light|theme/i))
      .filter({ visible: true }).first()
    await theme.click()
    await content(page).locator('html[data-theme=dark]').waitFor()
    await page.waitForTimeout(800)
    await shot(page, 'dark')
    await theme.click()
    await content(page).locator('html[data-theme=light]').waitFor()
    await page.waitForTimeout(800)
  })

  await step(page, 'hand over the saved personal settings', async () => {
    const reply = await page.evaluate(async () => {
      const response = await fetch('/api/admin/plugins/user-data/1/export')
      return { status: response.status, body: await response.text() }
    })
    assert.match(reply.body, /city:LON/)
    return reply
  })

  // Chrome ignores the phone's pixel density in a sandboxed frame that has its own process.
  const phoneBrowser = await chromium.launch({ channel: 'chrome', args: ['--disable-features=IsolateSandboxedIframes'] })
  const phone = await phoneBrowser.newContext({ ...settings, storageState: await desktop.storageState(),
    viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true })
  phone.setDefaultTimeout(10000)
  await phone.route('https://whentofly.io/**', route => route.abort())
  const small = await phone.newPage()
  watch(small)
  await step(small, 'phone', async () => {
    await small.goto('/trips/' + id)
    await closeNotices(small)
    await shot(small, 'step-phone')
    await openTab(small, true)
    const found = await results(small)
    await small.waitForTimeout(800)
    await shot(small, 'phone')
    await content(small).locator('#exact').evaluate(node => node.scrollIntoView())
    await shot(small, 'phone-results')
    const width = await small.locator('iframe[src*="/plugin-frame/"]').first().evaluate(frame => frame.clientWidth)
    const inside = await content(small).locator('html').evaluate(node => [node.clientWidth, node.scrollWidth])
    assert.deepEqual(inside, [width, width], 'The page fits the phone')
    return { ...await choices(small), flights: [found.exact.flights, found.near.flights] }
  })

  await browser.close()
  await phoneBrowser.close()
  console.log('console errors', JSON.stringify(report.console, null, 1))
  console.log('failed responses', JSON.stringify(report.failedResponses, null, 1))
  assert.deepEqual(report.failed, [], 'A step failed')
  assert.deepEqual(report.console, [], 'The browser console has errors')
}

main().then(() => { report.passed = true }, error => {
  report.error = error.message
  process.exitCode = 1
}).finally(() => {
  save()
  process.exit()
})
