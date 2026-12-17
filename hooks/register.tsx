import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, SessionContextUsage, SessionPromptCache, SessionRateLimit } from 'claude-code'

import type { Gauges, Limit } from '../types'

const gauges = atom({ plugin: 'master-bar', key: 'gauges' } as const, null)
const now = atom({ plugin: 'master-bar', key: 'now' } as const, 0)
const isRewriting = atom({ plugin: 'master-bar', key: 'isRewriting' } as const, false)
const undoText = atom({ plugin: 'master-bar', key: 'undoText' } as const, null)

/** How often the cache countdown is re-read. Local only: no model calls. */
const TICK_MS = 15_000

export const REWRITE_SYSTEM = `You are a prompt engineer. The user gives you a DRAFT prompt they are about to send to Claude Code, an agentic coding assistant working in their project. Rewrite the draft into a stronger, more ambitious prompt that gets a better result.

Do this:
- Keep the user's intent, scope of ownership and every concrete detail (file names, commands, errors, constraints, tone). Never invent facts about their project.
- State the goal and what "done" looks like, so the assistant can check its own work.
- Raise the ambition where it serves the goal: ask for the complete, polished solution rather than a minimal patch; ask it to handle edge cases, verify the result (run tests, build, or check output), and report what it changed and anything left open.
- Add structure (short sections or a list) only when the request has several parts.
- Write as the user, in the first person, addressing the assistant directly.
- Keep it as short as it can be while doing all of the above.

Reply with the rewritten prompt only: no preamble, no explanation, no quotes or code fences around it.`

function toLimit(limits: readonly SessionRateLimit[], kind: string): Limit | undefined {
  const found = limits.find(l => l.kind === kind)

  return found ? { percentUsed: found.percentUsed, resetsAt: found.resetsAt } : undefined
}

function toGauges(
  context: SessionContextUsage,
  rateLimits: readonly SessionRateLimit[],
  promptCache: SessionPromptCache | undefined,
): Gauges {
  return {
    contextPercent: context.percent,
    fiveHour: toLimit(rateLimits, 'five_hour'),
    sevenDay: toLimit(rateLimits, 'seven_day'),
    cacheExpiresAt: promptCache?.expiresAt,
    cacheIsWarm: promptCache?.isWarm,
  }
}

/** Minutes the cache stays warm, rounded up; 0 when cold or unknown. */
export function cacheMinutesLeft(g: Gauges | null, at: number): number {
  if (!g || g.cacheExpiresAt === undefined || g.cacheIsWarm === false) return 0
  const left = g.cacheExpiresAt - at

  return left > 0 ? Math.ceil(left / 60_000) : 0
}

/** Strips quotes or a code fence the model may wrap its answer in. */
export function cleanRewrite(text: string): string {
  let t = text.trim()
  const fence = t.match(/^```[a-z]*\n([\s\S]*?)\n```$/i)
  if (fence?.[1] !== undefined) t = fence[1].trim()
  if (t.length > 1 && /^["“]/.test(t) && /["”]$/.test(t)) t = t.slice(1, -1).trim()

  return t
}

function levelColor(pct: number): string {
  if (pct >= 80) return '#e5484d'
  if (pct >= 50) return '#f5a524'

  return '#30a46c'
}

function levelTheme(pct: number): 'error' | 'warning' | 'success' {
  if (pct >= 80) return 'error'
  if (pct >= 50) return 'warning'

  return 'success'
}

/** One SVG ring: a track, an arc for `pct`, the figure in the middle. */
export function ringSvg(pct: number | undefined, title = ''): string {
  const size = 30
  const r = 12
  const c = 2 * Math.PI * r
  const shown = pct === undefined ? 0 : Math.max(0, Math.min(100, pct))
  const dash = ((shown / 100) * c).toFixed(2)
  const label = pct === undefined ? '–' : `${Math.round(pct)}`
  const arc =
    pct === undefined
      ? ''
      : `<circle cx="15" cy="15" r="${r}" fill="none" stroke="${levelColor(shown)}" stroke-width="3.5" stroke-linecap="round" stroke-dasharray="${dash} ${c.toFixed(2)}" transform="rotate(-90 15 15)"/>`

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">` +
    (title ? `<title>${title.replace(/[<&>]/g, '')}</title>` : '') +
    `<circle cx="15" cy="15" r="${r}" fill="none" stroke="rgba(128,128,128,0.28)" stroke-width="3.5"/>` +
    arc +
    `<text x="15" y="15" text-anchor="middle" dominant-baseline="central" font-family="system-ui,sans-serif" font-size="9" font-weight="600" fill="#888">${label}</text>` +
    `</svg>`
  )
}

/** The terminal's ring: a pie glyph that fills in quarters. */
export function ringGlyph(pct: number | undefined): string {
  if (pct === undefined) return '○'
  const glyphs = ['○', '◔', '◑', '◕', '●']

  return glyphs[Math.max(0, Math.min(4, Math.round(pct / 25)))] ?? '○'
}

function resetText(limit: Limit | undefined, at: number): string | undefined {
  if (!limit?.resetsAt) return undefined
  const ms = Date.parse(limit.resetsAt) - at
  if (!Number.isFinite(ms) || ms <= 0) return undefined
  const h = Math.floor(ms / 3_600_000)
  const m = Math.ceil((ms % 3_600_000) / 60_000)
  if (h >= 24) return `resets in ${Math.floor(h / 24)}d ${h % 24}h`

  return h > 0 ? `resets in ${h}h ${m}m` : `resets in ${m}m`
}

async function masterPrompt($: EngineInterface, model: string) {
  if (await read($, isRewriting)) return
  const draft = (await $.prompt.read()).text
  if (!draft.trim()) {
    $.ui.toast('Type a draft in the prompt box first, then press Master prompt.')

    return
  }

  await update($, isRewriting, () => true)
  try {
    const reply = await $.model.complete({
      model,
      system: REWRITE_SYSTEM,
      prompt: `DRAFT:\n${draft}`,
      maxTokens: 4000,
    })
    if (!reply.isAnswered) {
      const why = reply.reason === 'api-error' ? `API error ${reply.status ?? ''}`.trim() : reply.reason
      $.ui.toast(`Master prompt failed: ${why}`)

      return
    }

    const rewritten = cleanRewrite(reply.text)
    if (!rewritten) {
      $.ui.toast('Master prompt came back empty; your draft is unchanged.')

      return
    }

    if ((await $.prompt.read()).text !== draft) {
      $.ui.toast('You edited the draft while it was being rewritten, so it was left as is. Press Master prompt again.')

      return
    }

    const filled = await $.prompt.fill({ text: rewritten, mode: 'replace' })
    if (filled.isFilled) await update($, undoText, () => draft)
    else $.ui.toast('Could not put the rewrite in the prompt box.')
  } finally {
    await update($, isRewriting, () => false)
  }
}

export const register: Register = (on, options) => {
  const model = typeof options.rewriteModel === 'string' ? options.rewriteModel : 'opus'

  on('session.start', async ($, e, next) => {
    const result = await next(e)
    const usage = await $.session.usage()
    await update($, gauges, () => toGauges(usage.context, usage.rateLimits, usage.promptCache))
    await update($, now, () => 0)
    // The cache countdown needs a clock; reading it costs nothing.
    $.clock.every(TICK_MS, async () => {
      const t = await $.clock.now()
      const g = await read($, gauges)
      const before = cacheMinutesLeft(g, await read($, now))
      if (before !== cacheMinutesLeft(g, t) || before === 0) await update($, now, () => t)
    })

    return result
  })

  on('session.measure', async ($, e, next) => {
    await update($, gauges, () => toGauges(e.context, e.rateLimits, e.promptCache))
    const t = await $.clock.now()
    await update($, now, () => t)

    return next(e)
  })

  on('prompt.submit', async ($, e, next) => {
    await update($, undoText, () => null)

    return next(e)
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)

    let g = await read($, gauges)
    if (g === null) {
      const usage = await $.session.usage()
      g = toGauges(usage.context, usage.rateLimits, usage.promptCache)
    }
    const stamp = await read($, now)
    const at = stamp > 0 ? stamp : await $.clock.now()
    const busy = await read($, isRewriting)
    const undo = await read($, undoText)

    const table = $.ui.resolve(e)
    const { Box, Text, Button } = table
    // The terminal draws no SVG: there the rings are pie glyphs.
    const Svg = e.surface !== 'terminal' && 'Svg' in table ? table.Svg : undefined

    const rings = [
      { key: 'ctx', name: 'Context', pct: g.contextPercent, note: undefined },
      { key: '5h', name: '5h', pct: g.fiveHour?.percentUsed, note: resetText(g.fiveHour, at) },
      { key: '7d', name: '7d', pct: g.sevenDay?.percentUsed, note: resetText(g.sevenDay, at) },
    ]

    const minutes = cacheMinutesLeft(g, at)
    const cache = minutes > 0 ? `Cache warm · ${minutes}m left` : 'Cache cold'

    const ringRow = rings.map(ring => {
      const figure = ring.pct === undefined ? '–' : `${Math.round(ring.pct)}%`
      const alt = `${ring.name} ${ring.pct === undefined ? 'no reading yet' : `${figure} used`}${ring.note ? `, ${ring.note}` : ''}`

      if (Svg) {
        return (
          <Box key={ring.key} flexDirection="row" alignItems="center" gap="xs">
            <Svg source={ringSvg(ring.pct, alt)} alt={alt} width={30} height={30} isInteractive />
            <Text size="footnote" dimColor>
              {ring.name}
            </Text>
          </Box>
        )
      }

      return (
        <Box key={ring.key} flexDirection="row" gap={1}>
          <Text color={ring.pct === undefined ? 'inactive' : levelTheme(ring.pct)}>{ringGlyph(ring.pct)}</Text>
          <Text dimColor>{`${ring.name} ${figure}`}</Text>
        </Box>
      )
    })

    return (
      <Box flexDirection="row" alignItems="center" justifyContent="space-between" gap="md">
        <Box flexDirection="row" alignItems="center" gap="md">
          {ringRow}
          <Text color={minutes > 0 ? 'warning' : 'inactive'}>{minutes > 0 ? '◉' : '◌'}</Text>
          <Text dimColor>{cache}</Text>
        </Box>
        <Box flexDirection="row" alignItems="center" gap="sm">
          {undo !== null && !busy ? (
            <Button
              key="undo"
              label="Undo"
              hotkey="u"
              variant="secondary"
              onPress={async () => {
                await $.prompt.fill({ text: undo, mode: 'replace' })
                await update($, undoText, () => null)
              }}
            />
          ) : null}
          <Button
            key="master"
            label={busy ? 'Rewriting…' : 'Master prompt'}
            hotkey="m"
            variant="primary"
            onPress={() => {
              void masterPrompt($, model)
            }}
          />
        </Box>
      </Box>
    )
  })
}
