export type Limit = { percentUsed: number; resetsAt?: string }

export type Gauges = {
  /** Context window fill, 0-100; absent before the first response. */
  contextPercent?: number
  fiveHour?: Limit
  sevenDay?: Limit
  /** When the prompt cache expires, in $.clock.now() milliseconds. */
  cacheExpiresAt?: number
  cacheIsWarm?: boolean
}

declare module 'claude-code' {
  interface PluginState {
    'master-bar': {
      gauges: Gauges | null
      now: number
      isRewriting: boolean
      undoText: string | null
    }
  }
}
