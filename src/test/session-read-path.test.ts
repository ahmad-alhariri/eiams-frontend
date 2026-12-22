import { describe, expect, it } from 'vitest'

import { applicationSourceFiles, readSource, relativeToRepo } from './support/source-scan'

/**
 * One session read path, one implementation.
 *
 * `useCachedSession` (src/modules/auth/hooks/use-cached-session.ts) exists
 * because four byte-identical private copies of the same `useQuery` had been
 * pasted into `route-guards.tsx`, `use-permission.ts`, `sidebar.tsx` and
 * `session-user-menu.tsx`. Copies of a cache observer are worse than copies of
 * a leaf: they can each drift on what they fetch and when, and the app then
 * has several partial views of who is signed in.
 *
 * This gate is deliberately narrow — it forbids re-opening a `useQuery` on the
 * session key, not merely re-declaring a hook of the same name. A second
 * observer under a different name is the failure this catches.
 *
 * Two named modules are exempt by path (`KNOWN_SESSION_QUERY_OWNERS`):
 * the shared observer itself and the application-root hydration hook, the
 * one query allowed to fetch into the cache the observer reads. Each
 * exemption is asserted below to contain exactly one matching query, so
 * stale exemptions fail loudly instead of silently widening the blind spot.
 *
 * Every scan here carries non-vacuity evidence, per `support/source-scan.ts`:
 * an "expect no offenders" assertion over an empty file set proves nothing.
 * The negative controls at the bottom start with the original copy, verbatim.
 */

/** A `useQuery` — generic or not — opened on the session key. */
const OWN_SESSION_QUERY =
  /useQuery\s*(?:<[^>]*>)?\s*\(\s*\{[^}]*queryKey\s*:\s*authSessionQueryKey\b/su

/** The shared observer itself: the canonical session-read path. */
const CANONICAL_SESSION_OBSERVER = 'src/modules/auth/hooks/use-cached-session.ts'

/**
 * Modules allowed to open a `useQuery` on the session key. The pattern is
 * applied to every production file; these paths are then excluded by name,
 * each for a distinct reason recorded here — never by narrowing the scan.
 * The pattern handles generic and non-generic calls.
 */
const KNOWN_SESSION_QUERY_OWNERS = new Set([
  // The shared cache observer (`enabled: false`, rejecting `queryFn`): it
  // only ever reads what hydration put in the cache.
  CANONICAL_SESSION_OBSERVER,
  // Application-root hydration: the one fetcher that populates that cache.
  'src/modules/auth/hooks/use-session-hydration.ts',
])

/**
 * Files whose source matches `pattern`.
 *
 * `support/source-scan.ts` does not export a shared `offenders` helper: the
 * existing scans each keep a private one because they also need their own
 * allow-marker handling. A fresh `lastIndex` is set per file because the
 * pattern carries /g and a shared instance would skip matches on every second
 * file.
 */
function filesMatching(pattern: RegExp, files: readonly string[]): string[] {
  return files.filter((file) => {
    pattern.lastIndex = 0
    return pattern.test(readSource(file))
  })
}

describe('single session-read path', () => {
  it('scans a production file set wide enough for the assertion to mean something', () => {
    // A floor rather than an exact pin, for the reason recorded in
    // design-token-literals.test.ts: every legitimate production file added
    // since this repo started pinning has broken a pin and turned the failure
    // into noise.
    expect(applicationSourceFiles().length).toBeGreaterThan(300)
  })

  it('no production file outside the known owners opens its own useQuery on the session key', () => {
    const found = filesMatching(OWN_SESSION_QUERY, applicationSourceFiles()).filter(
      (file) => !KNOWN_SESSION_QUERY_OWNERS.has(relativeToRepo(file)),
    )
    expect(
      found.map(relativeToRepo),
      `import and call the exported useCachedSession() from ${CANONICAL_SESSION_OBSERVER} instead of re-opening the session query`,
    ).toEqual([])
  })

  it('the canonical observer still exists and is exported', () => {
    expect(readSource(CANONICAL_SESSION_OBSERVER)).toContain('export function useCachedSession')
  })

  it('every known owner exemption is still detected by the pattern', () => {
    // Each owner must contain exactly one matching call: missing calls make
    // exemptions stale; duplicates indicate the owner has regressed.
    for (const file of KNOWN_SESSION_QUERY_OWNERS) {
      const matches = [...readSource(file).matchAll(new RegExp(OWN_SESSION_QUERY, 'gu'))]
      expect(matches, file).toHaveLength(1)
    }
  })

  it('would catch a second session query (non-vacuity)', () => {
    // Generic and non-generic spellings, tight and spaced: a copy pasted
    // without the `<SessionResponse>` type argument must not slip past.
    const offenders = [
      // The original copy, verbatim: generic, multiline.
      [
        'const { data } = useQuery<SessionResponse>({',
        '  queryKey: authSessionQueryKey,',
        '})',
      ].join('\n'),
      // Generic, tight whitespace.
      'useQuery<SessionResponse>({queryKey:authSessionQueryKey})',
      // Generic, whitespace around the colon.
      'useQuery<SessionResponse>({ queryKey : authSessionQueryKey })',
      // Non-generic, tight whitespace.
      'useQuery({queryKey:authSessionQueryKey})',
      // Non-generic, multiline.
      ['useQuery({', '  queryKey: authSessionQueryKey,', '})'].join('\n'),
      // Non-generic, whitespace around the colon.
      'useQuery({ queryKey : authSessionQueryKey })',
    ]
    for (const offender of offenders) {
      expect(OWN_SESSION_QUERY.test(offender), offender).toBe(true)
    }

    // A different key is a legitimate query and must not be flagged, in
    // either spelling — including a longer identifier that merely starts
    // with the session key's name.
    const valid = [
      'useQuery({queryKey: otherQueryKey})',
      'useQuery<OtherResponse>({ queryKey: otherQueryKey })',
      'useQuery({queryKey: authSessionQueryKeyExtra})',
    ]
    for (const source of valid) {
      expect(OWN_SESSION_QUERY.test(source), source).toBe(false)
    }

    // The canonical observer's own source matches too: its exclusion in the
    // scan above is by path, not by the pattern being blind to it.
    expect(OWN_SESSION_QUERY.test(readSource(CANONICAL_SESSION_OBSERVER))).toBe(true)
  })
})
