const { createRequire } = require('node:module')
const path = require('node:path')
const dns = require('node:dns').promises
const net = require('node:net')

const projectRoot = path.resolve(process.env.AUTOTEST_PROJECT_ROOT || process.cwd())
const projectRequire = createRequire(path.join(projectRoot, 'package.json'))
let chromium
try {
  chromium = projectRequire('playwright').chromium
} catch {
  chromium = projectRequire('@playwright/test').chromium
}

const startUrl = process.env.AUTOTEST_UI_URL
const goal = process.env.AUTOTEST_UI_GOAL || 'Explore visible navigation and form validation.'
const reportGoal = goal.replace(/(?:^|\D)\+?\d[\d\s().-]{5,}\d(?=\D|$)/g, ' [provided test number] ').replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[provided test email]')
const externalTarget = process.env.AUTOTEST_UI_EXTERNAL === '1'
const inputChecksEnabled = process.env.AUTOTEST_UI_INPUT_CHECKS === '1'
const createAccountEnabled = process.env.AUTOTEST_UI_CREATE_ACCOUNT === '1'
const testContact = String(process.env.AUTOTEST_UI_CONTACT || '').trim()
const testOtp = String(process.env.AUTOTEST_UI_OTP || '').trim()
const loginUser = String(process.env.AUTOTEST_UI_LOGIN_USER || '').trim()
const loginPassword = String(process.env.AUTOTEST_UI_LOGIN_PASSWORD || '')
const submitFormsEnabled = process.env.AUTOTEST_UI_SUBMIT_FORMS === '1'
const steps = []
let accountWriteWindowOpen = false

function localUrl(value) {
  const url = new URL(value)
  if (!['localhost', '127.0.0.1', '::1'].includes(url.hostname)) {
    throw new Error('Autonomous UI testing only opens apps served from this computer (localhost).')
  }
  return url
}

function isPublicAddress(address) {
  const version = net.isIP(address)
  if (version === 4) {
    const octets = address.split('.').map(Number)
    const [a, b] = octets
    return !(a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 192 && b === 88 && octets[2] === 99) || (a === 198 && (b === 18 || b === 19 || b === 51 && octets[2] === 100)) || (a === 203 && b === 0 && octets[2] === 113))
  }
  if (version === 6) {
    const normalized = address.toLowerCase()
    if (normalized.startsWith('::ffff:')) return isPublicAddress(normalized.slice(7))
    return !(normalized === '::' || normalized === '::1' || normalized.startsWith('fc') || normalized.startsWith('fd') || normalized.startsWith('fe8') || normalized.startsWith('fe9') || normalized.startsWith('fea') || normalized.startsWith('feb') || normalized.startsWith('ff') || normalized.startsWith('2001:db8:'))
  }
  return false
}

async function publicTargetUrl(value) {
  const url = new URL(value)
  if (url.protocol !== 'https:' || !url.hostname || url.username || url.password) {
    throw new Error('Enter a public HTTPS website URL without embedded credentials. Local projects can leave this field empty.')
  }
  const addresses = await dns.lookup(url.hostname, { all: true, verbatim: true })
  if (!addresses.length || addresses.some(({ address }) => !isPublicAddress(address))) {
    throw new Error('The website host must resolve only to public internet addresses. Local and private-network targets are blocked.')
  }
  return url
}

function addCheck(status, description, details) {
  const scrub = (value) => String(value).replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[test email]').replace(/(?:^|\D)\+?\d[\d\s().-]{5,}\d(?=\D|$)/g, ' [test number] ')
  description = scrub(description).slice(0, 180)
  details = scrub(details).slice(0, 400)
  steps.push({ status, description, details })
  const prefix = status === 'passed' ? 'PASS' : status === 'failed' ? 'FAIL' : 'REVIEW'
  console.log(`OFFLINE UI [${prefix}]: ${String(description).slice(0, 180)} — ${String(details).slice(0, 400)}`)
}

function allowedTarget(value, baseUrl) {
  try {
    const target = new URL(value, baseUrl)
    if (externalTarget) return target.protocol === 'https:' && (target.hostname === baseUrl.hostname || target.hostname.endsWith(`.${baseUrl.hostname}`))
    return ['localhost', '127.0.0.1', '::1'].includes(target.hostname)
  } catch { return false }
}

async function listControls(page, selector) {
  return page.locator(selector).evaluateAll((nodes) => nodes.map((node, index) => {
    node.setAttribute('data-autotest-offline-id', String(index))
    const labels = node.labels ? [...node.labels].map((label) => label.innerText).join(' ') : ''
    return {
      id: String(index), tag: node.tagName.toLowerCase(), type: String(node.getAttribute('type') || '').toLowerCase(),
      label: String(labels || node.getAttribute('aria-label') || node.innerText || node.getAttribute('title') || node.getAttribute('placeholder') || '').trim().replace(/\s+/g, ' ').slice(0, 100),
      href: node.href || '', target: node.target || '', disabled: Boolean(node.disabled),
      inForm: Boolean(node.form), visible: Boolean(node.getClientRects().length),
    }
  }).filter((item) => item.visible))
}

async function crawlSite(page, baseUrl) {
  const initialErrors = []
  const onPageError = (error) => initialErrors.push(error.message)
  page.on('pageerror', onPageError)
  const queue = [new URL(baseUrl.href)]
  const seen = new Set()
  const pageLimit = 60
  while (queue.length && seen.size < pageLimit) {
    const target = queue.shift()
    target.hash = ''
    const key = target.href
    if (seen.has(key)) continue
    seen.add(key)
    try {
      const priorErrorCount = initialErrors.length
      const response = await page.goto(key, { waitUntil: 'domcontentloaded', timeout: 15000 })
      const bodyText = await page.locator('body').innerText({ timeout: 2000 }).catch(() => '')
      const label = target.pathname || '/'
      if (!response || response.status() >= 400) addCheck('failed', `Page load · ${label}`, `The destination returned HTTP ${response?.status() ?? 'no response'}.`)
      else if (!bodyText.trim()) addCheck('failed', `Page load · ${label}`, 'The destination rendered no visible page content.')
      else if (initialErrors.length > priorErrorCount) addCheck('failed', `Page load · ${label}`, 'The page raised a JavaScript error while opening.')
      else addCheck('passed', `Page load · ${label}`, `The route loaded with visible content (HTTP ${response.status()}).`)
      const links = await listControls(page, 'a[href]')
      for (const link of links) {
        if (!link.href || link.target === '_blank' || !allowedTarget(link.href, baseUrl)) continue
        const labelText = `${link.label} ${link.href}`
        if (/logout|log-out|sign-out|delete|remove|destroy|checkout|payment|purchase|unsubscribe|mailto:|tel:/i.test(labelText)) continue
        const next = new URL(link.href, baseUrl)
        next.hash = ''
        if (!seen.has(next.href) && !queue.some((item) => item.href === next.href)) queue.push(next)
      }
      const menu = (await listControls(page, 'button:not([type="submit"]),[role="button"]')).find((item) => !item.disabled && !item.inForm && /menu|navigation|more pages|open navigation/i.test(item.label))
      if (menu) {
        await page.locator(`[data-autotest-offline-id="${menu.id}"]`).click({ timeout: 2500 }).catch(() => {})
        await page.waitForTimeout(120)
        const revealed = await listControls(page, 'a[href]')
        for (const link of revealed) {
          if (!link.href || link.target === '_blank' || !allowedTarget(link.href, baseUrl)) continue
          if (/logout|log-out|sign-out|delete|remove|destroy|checkout|payment|purchase|unsubscribe|mailto:|tel:/i.test(`${link.label} ${link.href}`)) continue
          const next = new URL(link.href, baseUrl)
          next.hash = ''
          if (!seen.has(next.href) && !queue.some((item) => item.href === next.href)) queue.push(next)
        }
      }
    } catch (error) {
      addCheck('failed', `Page load · ${target.pathname || '/'}`, `The route could not be opened: ${String(error?.message || error).slice(0, 220)}`)
    }
  }
  if (queue.length) addCheck('inconclusive', 'Page discovery', `Stopped at the ${pageLimit}-page safety limit; ${queue.length} discovered routes were not visited.`)
  else addCheck('passed', 'Page discovery', `Visited ${seen.size} unique in-scope route(s).`)
  page.off('pageerror', onPageError)
  return [...seen]
}

async function checkPageControls(page, pageUrl) {
  const controls = await listControls(page, 'button:not([type="submit"]),[role="tab"],[aria-expanded]')
  const safe = controls.filter((item) => !item.disabled && !item.inForm && item.label && !/delete|remove|destroy|checkout|payment|purchase|unsubscribe|logout|log.?out|sign.?out|save|submit|create account|register|publish|send message/i.test(item.label)).slice(0, 20)
  for (const control of safe) {
    await page.goto(pageUrl, { waitUntil: 'domcontentloaded', timeout: 10000 }).catch(() => {})
    const current = await listControls(page, 'button:not([type="submit"]),[role="tab"],[aria-expanded]')
    const match = current.find((item) => item.id === control.id && item.label === control.label) || current.find((item) => item.label === control.label)
    if (!match) { addCheck('inconclusive', `Control · ${control.label}`, 'The control was not present when the page was reopened.'); continue }
    try {
      await page.locator(`[data-autotest-offline-id="${match.id}"]`).click({ timeout: 3000 })
      await page.waitForTimeout(180)
      const body = await page.locator('body').innerText({ timeout: 1500 }).catch(() => '')
      if (!body.trim()) addCheck('failed', `Control · ${control.label}`, 'The control left the page without visible content.')
      else addCheck('passed', `Control · ${control.label}`, 'The control responded and the page continued to render.')
    } catch (error) {
      addCheck('failed', `Control · ${control.label}`, `The visible control could not be used: ${String(error?.message || error).slice(0, 180)}`)
    }
  }
  if (!safe.length) addCheck('inconclusive', `Controls · ${new URL(pageUrl).pathname || '/'}`, 'No safe non-submit buttons, tabs, or expandable controls were found on this page.')
}

async function checkPageLinks(page, pageUrl, baseUrl) {
  await page.goto(pageUrl, { waitUntil: 'domcontentloaded', timeout: 10000 }).catch(() => {})
  const links = await listControls(page, 'a[href]')
  const safe = links.filter((item) => item.href && item.target !== '_blank' && allowedTarget(item.href, baseUrl) && !/logout|log-out|sign-out|delete|remove|destroy|checkout|payment|purchase|unsubscribe|mailto:|tel:/i.test(`${item.label} ${item.href}`)).slice(0, 30)
  for (const link of safe) {
    await page.goto(pageUrl, { waitUntil: 'domcontentloaded', timeout: 10000 }).catch(() => {})
    const currentLinks = await listControls(page, 'a[href]')
    const current = currentLinks.find((item) => item.label === link.label && item.href === link.href)
    if (!current) { addCheck('inconclusive', `Link · ${link.label || 'internal link'}`, 'The link was not present when the page was reopened.'); continue }
    const beforeUrl = page.url()
    const beforeBody = await page.locator('body').innerText({ timeout: 1500 }).catch(() => '')
    try {
      const navigation = page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 2200 }).catch(() => null)
      await page.locator(`[data-autotest-offline-id="${current.id}"]`).click({ timeout: 3000 })
      const navigationResponse = await navigation
      await page.waitForTimeout(160)
      const afterBody = await page.locator('body').innerText({ timeout: 1500 }).catch(() => '')
      const target = new URL(link.href, baseUrl)
      if (!allowedTarget(page.url(), baseUrl)) addCheck('failed', `Link · ${link.label || target.pathname}`, 'The click left the authorized site scope and was blocked.')
      else if (navigationResponse && navigationResponse.status() >= 400) addCheck('failed', `Link · ${link.label || target.pathname}`, `The destination returned HTTP ${navigationResponse.status()}.`)
      else if (!afterBody.trim()) addCheck('failed', `Link · ${link.label || target.pathname}`, 'The link opened a page with no visible content.')
      else if (page.url() === beforeUrl && afterBody === beforeBody && target.href !== beforeUrl) addCheck('failed', `Link · ${link.label || target.pathname}`, 'Clicking the link did not navigate or change visible page content.')
      else addCheck('passed', `Link · ${link.label || target.pathname}`, 'The link click navigated or changed the visible page state.')
    } catch (error) {
      addCheck('failed', `Link · ${link.label || 'internal link'}`, `The link could not be clicked: ${String(error?.message || error).slice(0, 180)}`)
    }
  }
  if (!safe.length) addCheck('inconclusive', `Links · ${new URL(pageUrl).pathname || '/'}`, 'No safe in-scope links were available on this page.')
}

async function runRequestedFlow(page, baseUrl) {
  const genericGoals = new Set([
    'Check page loads, internal navigation, visible controls, input validation, and account creation when selected.',
    'Discover app pages, test navigation, validate fields, submit safe forms, and test login with supplied credentials.',
    'AutoTest offline UI checks',
  ])
  if (!goal.trim() || genericGoals.has(goal.trim())) return
  const segments = goal.split(/\s*(?:\bthen\b|->|→|\n|,)\s*/i).map((part) => part.replace(/^\s*(click|open|visit|select|tap|navigate to)\s+/i, '').trim()).filter(Boolean).slice(0, 8)
  const stopWords = new Set(['the', 'a', 'an', 'to', 'on', 'page', 'screen', 'button', 'link', 'click', 'open', 'visit', 'go', 'then'])
  for (const segment of segments) {
    const wanted = segment.toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length > 1 && !stopWords.has(word))
    if (!wanted.length) continue
    const controls = await listControls(page, 'a[href],button:not([type="submit"]),[role="link"],[role="button"]')
    const candidates = controls.filter((item) => !item.disabled && !item.inForm && (!item.href || allowedTarget(item.href, baseUrl)) && !/delete|remove|destroy|purchase|checkout|payment|logout|log.?out|sign.?out|publish|send message/i.test(item.label))
    const ranked = candidates.map((item) => {
      const haystack = `${item.label} ${item.href}`.toLowerCase()
      const matches = wanted.filter((word) => haystack.includes(word)).length
      return { item, score: matches / wanted.length }
    }).sort((a, b) => b.score - a.score)
    const match = ranked[0]
    if (!match || match.score < 0.5) {
      addCheck('inconclusive', `Requested flow · ${segment}`, 'No visible, safe link or button matched these instructions. Use the control’s visible label and separate actions with “then”.')
      continue
    }
    const label = match.item.label || segment
    try {
      const navigationPromise = page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 2500 }).catch(() => null)
      await page.locator(`[data-autotest-offline-id="${match.item.id}"]`).click({ timeout: 4000 })
      const navigationResponse = await navigationPromise
      await page.waitForTimeout(250)
      const text = await page.locator('body').innerText({ timeout: 2000 }).catch(() => '')
      if (navigationResponse && navigationResponse.status() >= 400) addCheck('failed', `Requested flow · ${label}`, `The destination returned HTTP ${navigationResponse.status()}.`)
      else if (!text.trim()) addCheck('failed', `Requested flow · ${label}`, 'The control left the page without visible content.')
      else addCheck('passed', `Requested flow · ${label}`, 'The requested visible control responded and the destination rendered content.')
    } catch (error) {
      addCheck('failed', `Requested flow · ${label}`, `The control could not be used: ${String(error?.message || error).slice(0, 200)}`)
    }
  }
}

async function visibleFields(page, includeSensitive = false) {
  const fields = await page.locator('input:not([type="hidden"]),textarea').evaluateAll((nodes) => nodes.map((node, index) => {
    const labels = node.labels ? [...node.labels].map((label) => label.innerText).join(' ') : ''
    const label = String(labels || node.getAttribute('aria-label') || node.getAttribute('placeholder') || node.getAttribute('name') || '').trim().replace(/\s+/g, ' ').slice(0, 90)
    node.setAttribute('data-autotest-field-id', String(index))
    return { id: String(index), type: String(node.type || 'text').toLowerCase(), name: String(node.name || ''), label,
      required: Boolean(node.required), maxLength: Number(node.maxLength || 0), minLength: Number(node.minLength || 0),
      pattern: String(node.pattern || ''), visible: Boolean(node.getClientRects().length), disabled: Boolean(node.disabled),
      autocomplete: String(node.autocomplete || ''), sensitive: /password|secret|token|otp|one.?time|verification.?code|credit.?card|cvv|card.?number/i.test(`${node.type} ${node.name} ${node.autocomplete} ${label}`) }
  }).filter((field) => field.visible && !field.disabled))
  return includeSensitive ? fields : fields.filter((field) => !field.sensitive)
}

async function runOfflineInputValidation(page) {
  const fields = (await visibleFields(page)).filter((field) => ['email', 'tel', 'text', 'search', 'url'].includes(field.type) || field.type === 'textarea').slice(0, 8)
  if (!fields.length) {
    addCheck('inconclusive', 'Input validation', 'No visible, non-secret text fields were available on this screen.')
    return
  }
  for (const field of fields) {
    const description = `Input · ${field.label || field.type}`
    const locator = page.locator(`[data-autotest-field-id="${field.id}"]`)
    const original = await locator.inputValue().catch(() => '')
    const cases = []
    if (field.required) cases.push({ name: 'required field', value: '', expectedInvalid: true })
    if (field.type === 'email') cases.push({ name: 'malformed email', value: 'not-an-email', expectedInvalid: true })
    if (field.type === 'tel') cases.push({ name: 'short phone number', value: '123', expectedInvalid: Boolean(field.pattern || field.minLength > 0) })
    if (['text', 'search', 'url', 'textarea'].includes(field.type)) {
      cases.push({ name: 'long text limit', value: 'A'.repeat(300), expectedInvalid: field.maxLength > 0 })
      cases.push({ name: 'markup-like text safety', value: '<autotest-probe>marker</autotest-probe>', safeText: true })
      cases.push({ name: 'whitespace handling', value: '   ', advisory: true })
    }
    for (const check of cases) {
      try {
        await locator.fill(check.value, { timeout: 3000 })
        await locator.blur().catch(() => {})
        await page.waitForTimeout(100)
        const state = await locator.evaluate((node) => ({ value: node.value, valid: typeof node.checkValidity === 'function' ? node.checkValidity() : true,
          ariaInvalid: node.getAttribute('aria-invalid') === 'true', maxLength: node.maxLength }))
        if (check.safeText) {
          const elementCount = await page.locator('autotest-probe').count().catch(() => 0)
          addCheck(elementCount ? 'failed' : 'passed', `${description} · ${check.name}`, elementCount ? 'Typed text was interpreted as an HTML element.' : 'Typed markup-like text was not interpreted as an HTML element.')
        } else if (check.expectedInvalid) {
          const rejected = !state.valid || state.ariaInvalid || (check.name === 'long text limit' && state.value.length <= state.maxLength)
          addCheck(rejected ? 'passed' : 'failed', `${description} · ${check.name}`, rejected ? 'The browser or page rejected or limited this value.' : 'The browser and visible field did not reject this invalid value.')
        } else if (check.advisory) {
          addCheck(state.ariaInvalid || !state.valid ? 'passed' : 'inconclusive', `${description} · ${check.name}`, state.ariaInvalid || !state.valid ? 'The browser or page marked this value invalid.' : 'Whitespace remained in the field; this probe was not submitted, so the app’s full validation was not verified.')
        } else {
          addCheck('inconclusive', `${description} · ${check.name}`, 'This field has no browser-visible constraint for this case; the form was not submitted.')
        }
      } catch (error) {
        addCheck('inconclusive', `${description} · ${check.name}`, `The browser could not complete this probe: ${String(error?.message || error).slice(0, 180)}`)
      }
    }
    await locator.fill(original, { timeout: 2000 }).catch(() => {})
  }
}

async function askTesterForOtp(page) {
  console.log('Tester action required: enter the test OTP in the visible Chromium prompt to continue.')
  await page.evaluate(() => {
    const overlay = document.createElement('div')
    overlay.id = 'autotest-otp-prompt'
    overlay.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:#070b12cc;display:grid;place-items:center;font:15px system-ui;color:#f8fafc'
    overlay.innerHTML = '<form style="width:min(420px,90vw);background:#171c26;border:1px solid #64748b;border-radius:12px;padding:24px;box-shadow:0 18px 60px #0009"><h2 style="margin:0 0 8px">Test verification code</h2><p style="color:#cbd5e1">AutoTest needs the OTP sent by your test app. Enter it here to continue the authorized flow.</p><input id="autotest-otp-value" autocomplete="one-time-code" inputmode="numeric" style="box-sizing:border-box;width:100%;padding:12px;border-radius:8px"/><div style="display:flex;justify-content:flex-end;gap:8px;margin-top:16px"><button type="button" id="autotest-otp-cancel">Stop this run</button><button type="submit">Continue test</button></div></form>'
    document.body.appendChild(overlay)
    overlay.querySelector('input').focus()
    overlay.querySelector('form').addEventListener('submit', (event) => { event.preventDefault(); window.__autotestOtp = overlay.querySelector('input').value; overlay.remove() })
    overlay.querySelector('#autotest-otp-cancel').addEventListener('click', () => { window.__autotestOtp = ''; overlay.remove() })
  })
  try {
    await page.waitForFunction(() => window.__autotestOtp !== undefined, undefined, { timeout: 300000 })
    return await page.evaluate(() => { const code = String(window.__autotestOtp || ''); delete window.__autotestOtp; return code })
  } catch {
    addCheck('inconclusive', 'OTP verification', 'The tester did not provide an OTP within five minutes.')
    return ''
  }
}

function isUnsafeForm(text) {
  return /delete|remove|destroy|checkout|payment|purchase|\bbuy\b|place order|order now|transaction|billing|credit.?card|bank transfer|refund|unsubscribe|cancel|reset password|password reset|change password|forgot password|recover account/i.test(text)
}

async function fillSafeForm(page, form, loginForm) {
  const fields = await form.locator('input:not([type="hidden"]),textarea,select').evaluateAll((nodes) => nodes.map((node, index) => {
    node.setAttribute('data-autotest-form-field', String(index))
    const labels = node.labels ? [...node.labels].map((label) => label.innerText).join(' ') : ''
    return { id: String(index), tag: node.tagName.toLowerCase(), type: String(node.type || '').toLowerCase(), name: String(node.name || ''), label: String(labels || node.getAttribute('aria-label') || node.getAttribute('placeholder') || node.name || '').trim(), required: Boolean(node.required), disabled: Boolean(node.disabled), visible: Boolean(node.getClientRects().length) }
  }).filter((field) => !field.disabled && field.visible))
  for (const field of fields) {
    const locator = form.locator(`[data-autotest-form-field="${field.id}"]`)
    const descriptor = `${field.label} ${field.name} ${field.type}`.toLowerCase()
    if (field.tag === 'select') {
      const options = await locator.locator('option').evaluateAll((nodes) => nodes.filter((option) => !option.disabled && option.value).map((option) => option.value))
      if (options.length && field.required) await locator.selectOption(options[0]).catch(() => {})
    } else if (['checkbox', 'radio'].includes(field.type)) {
      if (/agree|terms|privacy|consent|marketing|newsletter/i.test(descriptor)) continue
      if (field.required) await locator.check().catch(() => {})
    } else if (field.type === 'file') {
      if (field.required) return { ok: false, reason: 'The form requires a file upload; AutoTest will not invent or upload a file.' }
    } else if (field.type === 'password') {
      if (loginForm) { if (loginPassword) await locator.fill(loginPassword).catch(() => {}) }
      else await locator.fill(temporaryPassword()).catch(() => {})
    } else if (field.type === 'email') {
      await locator.fill(loginForm && loginUser ? loginUser : `autotest-${Date.now()}@example.invalid`).catch(() => {})
    } else if (field.type === 'tel') {
      await locator.fill(testContact && /phone|mobile|tel/i.test(descriptor) ? testContact : '2025550100').catch(() => {})
    } else if (field.type === 'number') {
      await locator.fill('1').catch(() => {})
    } else if (field.type === 'url') {
      await locator.fill('https://example.invalid').catch(() => {})
    } else if (field.tag === 'textarea') {
      await locator.fill('AutoTest safe test submission').catch(() => {})
    } else if (['text', 'search'].includes(field.type) || !field.type) {
      const value = loginForm && loginUser && /user|email|login|account/i.test(descriptor) ? loginUser : /name/i.test(descriptor) ? 'AutoTest QA' : /search/i.test(descriptor) ? 'autotest' : 'AutoTest safe test submission'
      await locator.fill(value).catch(() => {})
    }
  }
  const validity = await form.evaluate((node) => ({ valid: node.checkValidity(), message: [...node.elements].find((item) => !item.checkValidity())?.validationMessage || '' }))
  return validity.valid ? { ok: true } : { ok: false, reason: `Browser validation still rejects the test values${validity.message ? `: ${validity.message}` : '.'}` }
}

async function testFormsOnPage(page, pageUrl) {
  const forms = page.locator('form')
  const count = Math.min(await forms.count(), 12)
  for (let index = 0; index < count; index += 1) {
    const form = forms.nth(index)
    if (!await form.isVisible().catch(() => false)) continue
    const descriptorText = await form.evaluate((node) => `${node.innerText || ''} ${node.getAttribute('aria-label') || ''} ${node.action || ''} ${node.getAttribute('method') || 'get'}`).catch(() => '')
    const fieldText = await form.locator('input:not([type="hidden"]),textarea,select').evaluateAll((nodes) => nodes.map((node) => `${node.type || ''} ${node.name || ''} ${node.placeholder || ''} ${node.labels ? [...node.labels].map((label) => label.innerText).join(' ') : ''}`).join(' ')).catch(() => '')
    const descriptor = `${descriptorText} ${fieldText}`
    const label = (descriptor.replace(/\s+/g, ' ').trim().slice(0, 90) || `form ${index + 1}`)
    if (isUnsafeForm(descriptor)) { addCheck('inconclusive', `Form · ${label}`, 'Skipped because this form appears to make a destructive or financial change.'); continue }
    const passwordRecovery = /reset password|password reset|change password|forgot password|recover account/i.test(descriptor)
    const loginForm = !passwordRecovery && (/sign.?in|log.?in|authenticate/i.test(descriptor) || (/password/i.test(descriptor) && /email|user.?name|account/i.test(descriptor)))
    const signupForm = /sign.?up|register|create account/i.test(descriptor)
    if (signupForm) { addCheck('inconclusive', `Form · ${label}`, createAccountEnabled ? 'This registration form is handled by the dedicated account-creation flow.' : 'Sign-up submission is opt-in. Enable Create a test account to submit this form.'); continue }
    if (loginForm && (!loginUser || !loginPassword)) { addCheck('inconclusive', `Login · ${label}`, 'Add a dedicated test username/email and password in Autonomous UI settings to exercise login.'); continue }
    if (!submitFormsEnabled) { addCheck('inconclusive', `Form · ${label}`, 'Safe form submissions are disabled for this run.'); continue }
    const filled = await fillSafeForm(page, form, loginForm)
    if (!filled.ok) { addCheck('inconclusive', `${loginForm ? 'Login' : 'Form'} · ${label}`, filled.reason); continue }
    const submit = form.locator('button[type="submit"],input[type="submit"],button:not([type="button"])').first()
    if (!await submit.count() || !await submit.isVisible().catch(() => false)) { addCheck('inconclusive', `Form · ${label}`, 'No visible submit button was found.'); continue }
    const writeMethod = await form.getAttribute('method').catch(() => 'get')
    if (loginForm && String(writeMethod || 'get').toLowerCase() === 'get') { addCheck('inconclusive', `Login · ${label}`, 'Refused to send login credentials in a GET URL.'); continue }
    const pageErrors = []
    const httpErrors = []
    const onError = (error) => pageErrors.push(error.message)
    const onResponse = (response) => { if (response.status() >= 400) httpErrors.push(response.status()) }
    page.on('pageerror', onError)
    page.on('response', onResponse)
    accountWriteWindowOpen = true
    try {
      const navigation = page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 3000 }).catch(() => null)
      await submit.click({ timeout: 5000 })
      await navigation
      await page.waitForTimeout(1200)
      const responseText = await page.locator('body').innerText({ timeout: 2000 }).catch(() => '')
      if (pageErrors.length) addCheck('failed', `${loginForm ? 'Login' : 'Form'} submission · ${label}`, 'The page raised a JavaScript error while processing the submitted test data.')
      else if (httpErrors.length) addCheck('failed', `${loginForm ? 'Login' : 'Form'} submission · ${label}`, `The submission triggered an HTTP ${httpErrors[0]} response.`)
      else if (loginForm && /invalid password|incorrect password|invalid credentials|login failed|unable to log in/i.test(responseText)) addCheck('failed', `Login · ${label}`, 'The test account credentials were rejected by the app.')
      else if (loginForm && await page.locator('input[type="password"]').count()) addCheck('failed', `Login · ${label}`, 'The app still displays a password field after submission; login did not reach an authenticated state.')
      else if (loginForm && !/dashboard|welcome|sign out|log out|profile|my account/i.test(responseText)) addCheck('inconclusive', `Login · ${label}`, 'The form submitted, but the page did not provide a clear authenticated-state indicator.')
      else if (!loginForm && /something went wrong|unexpected error|failed to (save|submit|create|update)|invalid input|please correct the following errors/i.test(responseText)) addCheck('failed', `Form submission · ${label}`, 'The app displayed an error while processing valid test values.')
      else addCheck('passed', `${loginForm ? 'Login' : 'Form'} submission · ${label}`, `Submitted safe test values using ${String(writeMethod || 'get').toUpperCase()} and the app rendered a response. Review whether the expected app state changed.`)
    } catch (error) {
      addCheck('failed', `${loginForm ? 'Login' : 'Form'} submission · ${label}`, `The form could not be submitted: ${String(error?.message || error).slice(0, 180)}`)
    } finally {
      accountWriteWindowOpen = false
      page.off('pageerror', onError)
      page.off('response', onResponse)
    }
    if (page.url() !== pageUrl) await page.goto(pageUrl, { waitUntil: 'domcontentloaded', timeout: 10000 }).catch(() => {})
  }
}

function temporaryPassword() {
  return `At${require('node:crypto').randomBytes(12).toString('base64url')}9!`
}

async function signupEntry(page, baseUrl) {
  const controls = await listControls(page, 'a[href],button,[role="button"]')
  const entry = controls.find((item) => !item.disabled && /create account|sign up|signup|register|join now|join as|start free/i.test(item.label) && (!item.href || allowedTarget(item.href, baseUrl)))
  if (!entry) return false
  try {
    await page.locator(`[data-autotest-offline-id="${entry.id}"]`).click({ timeout: 5000 })
    await page.waitForLoadState('domcontentloaded', { timeout: 4000 }).catch(() => {})
    await page.waitForTimeout(250)
    return true
  } catch { return false }
}

async function submitRegistration(page) {
  const submit = page.locator('button[type="submit"],input[type="submit"],form button:not([type="button"])').first()
  if (!await submit.count() || !await submit.isVisible().catch(() => false)) return false
  accountWriteWindowOpen = true
  try {
    await submit.click({ timeout: 5000 })
    await page.waitForTimeout(1800)
    return true
  } catch { return false }
  finally { accountWriteWindowOpen = false }
}

async function runTestAccountCreation(page, baseUrl) {
  if (!createAccountEnabled) return
  if (!testContact) {
    addCheck('inconclusive', 'Create test account', 'No test email or phone number was supplied.')
    return
  }
  await page.goto(baseUrl.href, { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {})
  if (!await signupEntry(page, baseUrl)) {
    addCheck('inconclusive', 'Create test account', 'No visible sign-up or create-account control was found.')
    return
  }
  const fields = await visibleFields(page, true)
  const isEmail = testContact.includes('@')
  const contactField = fields.find((field) => isEmail
    ? field.type === 'email' || /e.?mail/i.test(`${field.label} ${field.name}`)
    : field.type === 'tel' || /phone|mobile|telephone/i.test(`${field.label} ${field.name}`))
  if (!contactField) {
    addCheck('inconclusive', 'Create test account', 'The sign-up form did not show a field matching the supplied test email or phone.')
    return
  }
  await page.locator(`[data-autotest-field-id="${contactField.id}"]`).fill(testContact, { timeout: 3000 })
  const password = temporaryPassword()
  for (const field of fields) {
    const locator = page.locator(`[data-autotest-field-id="${field.id}"]`)
    if (/password/i.test(`${field.type} ${field.name} ${field.label}`)) await locator.fill(password, { timeout: 3000 }).catch(() => {})
    else if (field.type === 'text' && field.id !== contactField.id && field.required && /name/i.test(`${field.label} ${field.name}`)) await locator.fill('AutoTest QA', { timeout: 3000 }).catch(() => {})
  }
  const uncheckedConsent = await page.locator('form input[type="checkbox"]:not(:checked)').evaluateAll((nodes) => nodes.some((node) => {
    const label = node.labels ? [...node.labels].map((item) => item.innerText).join(' ') : ''
    return node.required || /agree|terms|privacy/i.test(label)
  })).catch(() => false)
  if (uncheckedConsent) {
    addCheck('inconclusive', 'Create test account', 'The form requires a terms or consent checkbox. AutoTest will not accept legal terms on the tester’s behalf.')
    return
  }
  if (!await submitRegistration(page)) {
    addCheck('failed', 'Create test account', 'The sign-up form could not be submitted with the supplied test contact.')
    return
  }
  const otpField = (await visibleFields(page, true)).find((field) => /otp|one.?time|verification.?code|security.?code|\bcode\b/i.test(`${field.label} ${field.name} ${field.autocomplete}`))
  if (otpField) {
    const otp = testOtp || await askTesterForOtp(page)
    if (!otp) return
    await page.locator(`[data-autotest-field-id="${otpField.id}"]`).fill(otp, { timeout: 3000 })
    if (!await submitRegistration(page)) {
      addCheck('failed', 'Verify test account', 'The OTP form could not be submitted.')
      return
    }
  }
  const after = await page.locator('body').innerText({ timeout: 2000 }).catch(() => '')
  const stillSignup = (await visibleFields(page)).some((field) => field.id === contactField.id)
  if (/welcome|account created|registration complete|verification successful|successfully registered|dashboard/i.test(after) || (!otpField && !stillSignup && new URL(page.url()).pathname !== new URL(baseUrl.href).pathname)) {
    addCheck('passed', otpField ? 'Verify test account' : 'Create test account', otpField ? 'The verification flow completed and the app showed a success state.' : 'The registration flow left the sign-up form and showed a completed account flow.')
  } else {
    addCheck('inconclusive', otpField ? 'Verify test account' : 'Create test account', 'The app did not show a clear completion state. Review the browser window and run output; the contact and OTP values are not shown there.')
  }
}

async function run() {
  const url = externalTarget ? await publicTargetUrl(startUrl) : localUrl(startUrl)
  const browser = await chromium.launch({ headless: false, slowMo: 180 })
  const context = await browser.newContext({ viewport: { width: 1365, height: 900 }, serviceWorkers: 'block' })
  await context.route('**/*', (route) => {
    const requestUrl = new URL(route.request().url())
    const method = route.request().method().toUpperCase()
    if (!['GET', 'HEAD', 'OPTIONS'].includes(method) && !(accountWriteWindowOpen && ['POST', 'PUT', 'PATCH'].includes(method) && (submitFormsEnabled || createAccountEnabled))) return route.abort('blockedbyclient')
    if (!externalTarget && ['localhost', '127.0.0.1', '::1'].includes(requestUrl.hostname)) return route.continue()
    if (externalTarget) {
      const withinTarget = requestUrl.hostname === url.hostname || requestUrl.hostname.endsWith(`.${url.hostname}`)
      if (withinTarget && requestUrl.protocol === 'https:') {
        return dns.lookup(requestUrl.hostname, { all: true, verbatim: true }).then((addresses) => {
          if (addresses.length && addresses.every(({ address }) => isPublicAddress(address))) return route.continue()
          return route.abort('blockedbyclient')
        }).catch(() => route.abort('blockedbyclient'))
      }
    }
    return route.abort('blockedbyclient')
  })
  const page = await context.newPage()
  const safeDisplayUrl = new URL(url.href)
  safeDisplayUrl.search = ''
  safeDisplayUrl.hash = ''
  const runtimeErrors = []
  page.on('pageerror', (error) => runtimeErrors.push(error.message))
  let stopReason = 'Offline browser checks completed.'
  try {
    const discoveredPages = await crawlSite(page, url)
    await page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: 12000 }).catch(() => {})
    await runRequestedFlow(page, url)
    for (const pageUrl of discoveredPages) {
      await page.goto(pageUrl, { waitUntil: 'domcontentloaded', timeout: 12000 }).catch(() => {})
      await checkPageLinks(page, pageUrl, url)
      await checkPageControls(page, pageUrl)
      await page.goto(pageUrl, { waitUntil: 'domcontentloaded', timeout: 12000 }).catch(() => {})
      if (inputChecksEnabled) await runOfflineInputValidation(page)
      await testFormsOnPage(page, pageUrl)
    }
    if (loginUser && loginPassword) {
      const authenticatedPages = await crawlSite(page, url)
      for (const pageUrl of authenticatedPages) {
        if (discoveredPages.includes(pageUrl)) continue
        await page.goto(pageUrl, { waitUntil: 'domcontentloaded', timeout: 12000 }).catch(() => {})
        await checkPageLinks(page, pageUrl, url)
        await checkPageControls(page, pageUrl)
        await page.goto(pageUrl, { waitUntil: 'domcontentloaded', timeout: 12000 }).catch(() => {})
        if (inputChecksEnabled) await runOfflineInputValidation(page)
        await testFormsOnPage(page, pageUrl)
      }
    }
    if (createAccountEnabled) {
      await runTestAccountCreation(page, url)
    }
    if (runtimeErrors.length) addCheck('failed', 'Page runtime errors', `The page raised ${runtimeErrors.length} JavaScript error(s) during the checks.`)
    else addCheck('passed', 'Page runtime errors', 'No uncaught page errors were observed during the checks.')
    stopReason = 'Offline Playwright checks completed. In-scope pages and forms were checked; payment and destructive forms were skipped.'
  } finally {
    await browser.close()
  }
  const passed = steps.filter((step) => step.status === 'passed').length
  const failed = steps.filter((step) => step.status === 'failed').length
  const inconclusive = steps.filter((step) => step.status === 'inconclusive').length
  console.log('\n--- AUTONOMOUS UI REPORT BEGIN ---')
  console.log(`Target URL: ${safeDisplayUrl.href}`)
  console.log(`Goal: ${reportGoal}`)
  console.log('Mode: Offline Playwright')
  console.log(`Checks: ${steps.length} · ${passed} passed · ${failed} failed · ${inconclusive} inconclusive`)
  console.log(`Total checks: ${steps.length}`)
  console.log(`Inconclusive checks: ${inconclusive}`)
  console.log(`Stopped: ${stopReason}`)
  for (const [index, step] of steps.entries()) {
    const prefix = step.status === 'passed' ? '✓ PASS' : step.status === 'failed' ? '✗ FAIL' : '○ REVIEW'
    console.log(`${prefix}: ${index + 1}. ${step.description} — ${step.details}`)
  }
  console.log('--- AUTONOMOUS UI REPORT END ---')
  if (!steps.length) {
    console.error('Offline Playwright did not complete any UI checks. Review the run output and try again.')
    process.exitCode = 1
    return
  }
  if (failed || inconclusive || !passed) process.exitCode = 1
}

run().catch((error) => {
  console.error(`Offline Autonomous UI run failed: ${error?.message || error}`)
  console.log('\n--- AUTONOMOUS UI REPORT BEGIN ---')
  console.log(`Target URL: ${(() => { try { const safe = new URL(startUrl || 'http://localhost'); safe.search = ''; safe.hash = ''; return safe.href } catch { return 'Local app' } })()}`)
  console.log(`Goal: ${reportGoal}`)
  console.log('Mode: Offline Playwright')
  console.log(`Checks: ${steps.length} · ${steps.filter((step) => step.status === 'passed').length} passed · ${steps.filter((step) => step.status === 'failed').length} failed · ${steps.filter((step) => step.status === 'inconclusive').length} inconclusive`)
  console.log(`Total checks: ${steps.length}`)
  console.log(`Inconclusive checks: ${steps.filter((step) => step.status === 'inconclusive').length}`)
  console.log(`Stopped: ${error?.message || error}`)
  for (const [index, step] of steps.entries()) {
    const prefix = step.status === 'passed' ? '✓ PASS' : step.status === 'failed' ? '✗ FAIL' : '○ REVIEW'
    console.log(`${prefix}: ${index + 1}. ${step.description} — ${step.details}`)
  }
  console.log('--- AUTONOMOUS UI REPORT END ---')
  process.exitCode = 1
})
