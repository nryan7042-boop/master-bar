import { expect, mock, test } from 'claude-code/testing'
import type { On, SessionUsage } from 'claude-code'

const T0 = 1_800_000_000_000

const BAND = {
  plugin: 'master-bar',
  component: 'AbovePrompt',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 10,
    bodyColumns: 100,
    scroll: { offset: 0, bodyRows: 10 },
    view: {},
  },
} as const

function usage(cacheExpiresAt?: number): SessionUsage {
  return {
    startedAt: T0,
    context: { tokens: 42_000, window: 200_000, percent: 21 },
    rateLimits: [
      { kind: 'five_hour', percentUsed: 63.5, resetsAt: new Date(T0 + 2 * 3_600_000).toISOString() },
      { kind: 'seven_day', percentUsed: 88, resetsAt: new Date(T0 + 3 * 86_400_000).toISOString() },
    ],
    promptCache:
      cacheExpiresAt === undefined
        ? undefined
        : { isWarm: cacheExpiresAt > T0, expiresAt: cacheExpiresAt, ttl: '1h' },
  }
}

/** The engine beneath the mod: usage figures, the prompt box, a counted model. */
function world(on: On, opts: { cacheExpiresAt?: number; draft?: string; reply?: string } = {}) {
  const clock = mock.clock(on, { now: T0 })
  const box = { text: opts.draft ?? '' }
  const calls = { model: [] as { system: unknown; prompt: unknown; model: string }[], toasts: [] as string[] }

  on('session.usage', () => ({ value: usage(opts.cacheExpiresAt) }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('prompt.read', () => ({ value: { text: box.text, cursor: box.text.length } }))
  on('prompt.fill', (_, e) => {
    box.text = e.text

    return { isFilled: true, text: e.text, cursor: e.text.length }
  })
  on('model.complete', (_, e) => {
    calls.model.push({ system: e.system, prompt: e.prompt, model: e.model })

    return { value: { isAnswered: true, text: opts.reply ?? 'BETTER', model: e.model, usage: {} } } as never
  })
  on('ui.toast', (_, e) => {
    calls.toasts.push(typeof e === 'string' ? e : String((e as { text?: string }).text))

    return { value: undefined }
  })

  return { clock, box, calls }
}

for (const surface of ['terminal', 'desktop'] as const) {
  test(`${surface}: rings show context, 5h and 7d; cache shows warm minutes`, async ($, on) => {
    const { calls } = world(on, { cacheExpiresAt: T0 + 42 * 60_000 })
    await $.session.start({ cwd: '/', surface, isInteractive: true })

    const ui = await $.ui.mount({ ...BAND, surface })
    if (surface === 'desktop') {
      const svg = await ui.find({ type: 'Svg' })
      expect(svg?.props.alt).toBe('Context 21% used')
      expect(await ui.find({ type: 'Svg', alt: /^5h 64% used, resets in 2h/ } as never)).toBeTruthy()
      expect(await ui.find({ type: 'Svg', alt: /^7d 88% used, resets in 3d/ } as never)).toBeTruthy()
    } else {
      expect((await ui.find({ type: 'Text', text: /Context/ }))?.text).toBe('Context 21%')
      expect((await ui.find({ type: 'Text', text: /5h/ }))?.text).toBe('5h 64%')
      expect((await ui.find({ type: 'Text', text: /7d/ }))?.text).toBe('7d 88%')
    }
    expect((await ui.find({ type: 'Text', text: /Cache/ }))?.text).toBe('Cache warm · 42m left')
    expect(await ui.find({ type: 'Button', key: 'master' })).toBeTruthy()
    // Drawing the bar makes no model calls.
    expect(calls.model.length).toBe(0)
    await ui.unmount()
  })

  test(`${surface}: the cache counts down and goes cold`, async ($, on) => {
    const { clock, calls } = world(on, { cacheExpiresAt: T0 + 2 * 60_000 })
    await $.session.start({ cwd: '/', surface, isInteractive: true })
    const ui = await $.ui.mount({ ...BAND, surface })
    expect((await ui.find({ type: 'Text', text: /Cache/ }))?.text).toBe('Cache warm · 2m left')

    await clock.advance(75_000)
    expect((await ui.find({ type: 'Text', text: /Cache/ }))?.text).toBe('Cache warm · 1m left')

    await clock.advance(60_000)
    expect((await ui.find({ type: 'Text', text: /Cache/ }))?.text).toBe('Cache cold')
    expect(calls.model.length).toBe(0)
    await ui.unmount()
  })

  test(`${surface}: Master prompt rewrites the draft in the box, and Undo restores it`, async ($, on) => {
    const { box, calls } = world(on, { draft: 'fix the login bug', reply: '```\nFix the login bug properly.\n```' })
    await $.session.start({ cwd: '/', surface, isInteractive: true })
    const ui = await $.ui.mount({ ...BAND, surface })

    await ui.press({ key: 'master' })
    expect(calls.model.length).toBe(1)
    expect(calls.model[0]?.model).toBe('opus')
    expect(calls.model[0]?.prompt).toBe('DRAFT:\nfix the login bug')
    expect(String(calls.model[0]?.system)).toContain('more ambitious prompt')
    expect(box.text).toBe('Fix the login bug properly.')

    await ui.press({ key: 'undo' })
    expect(box.text).toBe('fix the login bug')
    expect(await ui.find({ type: 'Button', key: 'undo' })).toBeUndefined()
    await ui.unmount()
  })
}

test('an empty draft calls no model and says why', async ($, on) => {
  const { calls, box } = world(on, { draft: '   ' })
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  await ui.press({ key: 'master' })
  expect(calls.model.length).toBe(0)
  expect(box.text).toBe('   ')
  expect(calls.toasts.join(' ')).toMatch(/Type a draft/)
  await ui.unmount()
})

test('the rewrite model follows the option', { options: { rewriteModel: 'haiku' } }, async ($, on) => {
  const { calls } = world(on, { draft: 'add tests' })
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  await ui.press({ key: 'master' })
  expect(calls.model[0]?.model).toBe('haiku')
  await ui.unmount()
})

test('before any reading the rings say so and the cache is cold', async ($, on) => {
  on('session.usage', () => ({ value: { startedAt: T0, context: { window: 200_000 }, rateLimits: [] } }))
  mock.clock(on, { now: T0 })
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /Context/ }))?.text).toBe('Context –')
  expect((await ui.find({ type: 'Text', text: /Cache/ }))?.text).toBe('Cache cold')
  await ui.unmount()
})

test('a failed rewrite leaves the draft as it was and says why', async ($, on) => {
  const box = { text: 'ship it' }
  const toasts: string[] = []
  mock.clock(on, { now: T0 })
  on('session.usage', () => ({ value: usage() }))
  on('prompt.read', () => ({ value: { text: box.text, cursor: 0 } }))
  on('prompt.fill', (_, e) => {
    box.text = e.text

    return { isFilled: true, text: e.text, cursor: 0 }
  })
  on('model.complete', () => ({ value: { isAnswered: false, reason: 'api-error', status: 529 } }) as never)
  on('ui.toast', (_, e) => {
    toasts.push(String((e as { text?: string }).text ?? e))

    return { value: undefined }
  })
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  await ui.press({ key: 'master' })
  expect(box.text).toBe('ship it')
  expect(toasts.join(' ')).toMatch(/Master prompt failed: API error 529/)
  expect((await ui.find({ type: 'Button', key: 'master' }))?.text).toBe('Master prompt')
  await ui.unmount()
})
