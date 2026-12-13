import type { ReactNode } from 'react'
import { IconMenu2 } from '@tabler/icons-react'

import { cn } from '@/shared/utils/class-names'
import { useUiStore } from '@/shared/store/ui.store'
import { ROUTE_PATHS } from '@/config/routes'
import {
  toSessionUserDisplayName,
  toSessionUserInitials,
} from '@/modules/auth/services/session-display'
import type { SessionUser } from '@/modules/auth/types/session.types'

/**
 * Presentation projection for the static fallback user block. It accepts
 * either the session projection's name fields or a precomputed
 * `displayName`; in both cases the visible name and avatar initials are
 * derived through the shared session-display helpers, so this block agrees
 * character-for-character with the injected session menu above it
 * (`SessionUserMenu`): two words contribute their first letters, a
 * one-word name contributes a single initial.
 */
export interface HeaderUser {
  readonly id?: string
  readonly email?: string
  readonly firstName?: string
  readonly lastName?: string
  readonly employeeId?: string | null
  readonly employeeName?: string | null
  readonly displayName?: string
  readonly roleName?: string
}

type AppHeaderProps = {
  /** Breadcrumb trail rendered in the center region (delivered by e05-t06). */
  breadcrumb?: ReactNode
  /** Auth feature composition mounted beside the session controls. */
  /**
   * Auth feature composition for the session user block and its dropdown
   * (ui-design 4.2: avatar, name, role, caret, menu). Injected rather than
   * observed here: the header frame stays provider-free — the auth module owns
   * the session read and sign-out — and it replaces the static `user` block
   * when both are supplied.
   */
  userMenu?: ReactNode
  /** Authenticated session identity — supplied by e06 once auth lands. */
  user?: HeaderUser | undefined
}

/**
 * Application header frame (ui-design.md 4.2): 64px forest bar. Brand block,
 * collapse/menu triggers, center breadcrumb region, and the session user
 * block (avatar circle with forest initials on golden wheat, name + role)
 * followed by the dropdown caret that opens the injected user menu. Until a
 * session exists neither the user block nor the caret is rendered. There is
 * no notification control: no caller ever supplied a count and the bell had
 * no action, so it was removed rather than left as a dead control.
 *
 * Every control in the bar carries the documented 2px Mountain Teal focus ring
 * (`focus-visible:ring-2 focus-visible:ring-ring`, design-tokens.md §8) — the
 * same treatment the session trigger in this bar already had.
 */
function AppHeader({ breadcrumb, userMenu, user }: AppHeaderProps) {
  const collapsed = useUiStore((state) => state.sidebarCollapsed)
  const toggleCollapsed = useUiStore((state) => state.toggleSidebarCollapsed)
  const setDrawerOpen = useUiStore((state) => state.setSidebarDrawerOpen)

  // Adapt the presentation projection to the session shape the shared
  // helpers consume, so the fallback block and `SessionUserMenu` derive the
  // same name and initials from the same identity.
  const sessionUser: SessionUser | undefined =
    user === undefined
      ? undefined
      : {
          id: user.id ?? '',
          email: user.email ?? '',
          firstName: user.firstName ?? user.displayName ?? '',
          lastName: user.lastName ?? '',
          employeeId: user.employeeId ?? null,
          employeeName: user.employeeName ?? null,
        }
  const userDisplayName = sessionUser === undefined ? '' : toSessionUserDisplayName(sessionUser)
  const userInitials = sessionUser === undefined ? '' : toSessionUserInitials(sessionUser)

  return (
    <header
      data-slot="app-header"
      className="sticky top-0 z-40 flex h-16 shrink-0 items-center gap-3 bg-forest px-4 text-white"
    >
      <button
        type="button"
        aria-label="فتح قائمة التنقل"
        className="flex size-10 items-center justify-center rounded-md hover:bg-forest-light focus-visible:ring-2 focus-visible:ring-ring sm:size-9 lg:hidden"
        onClick={() => setDrawerOpen(true)}
      >
        <IconMenu2 size={20} aria-hidden />
      </button>
      <button
        type="button"
        aria-label={collapsed ? 'توسيع القائمة الجانبية' : 'طي القائمة الجانبية'}
        className="hidden size-10 items-center justify-center rounded-md hover:bg-forest-light focus-visible:ring-2 focus-visible:ring-ring sm:size-9 lg:flex"
        onClick={toggleCollapsed}
      >
        <IconMenu2
          size={20}
          aria-hidden
          className={cn('transition-transform duration-300', collapsed && 'rotate-180')}
        />
      </button>

      <a
        href={ROUTE_PATHS.dashboard}
        className="flex min-h-10 items-center gap-2 rounded-md text-lg font-bold focus-visible:ring-2 focus-visible:ring-ring"
        aria-label="الرئيسية"
      >
        <span className="flex size-8 items-center justify-center rounded-md bg-golden-wheat text-sm font-black text-forest">
          هـ
        </span>
        EIAMS
      </a>

      <div
        data-slot="app-header-breadcrumb"
        className="hidden min-w-0 flex-1 items-center ps-4 lg:flex"
      >
        {breadcrumb}
      </div>

      <div className="ms-auto flex shrink-0 items-center gap-3">
        {userMenu ??
          (user ? (
            <div data-slot="app-header-user" className="flex items-center gap-2">
              <span
                aria-hidden
                className="flex size-9 items-center justify-center rounded-full bg-golden-wheat text-sm font-bold text-forest"
              >
                {userInitials}
              </span>
              <span className="hidden max-w-40 truncate text-start md:block">
                <span className="block truncate text-sm font-medium text-white">
                  {userDisplayName}
                </span>
                {user.roleName ? (
                  <span className="block truncate text-xs text-sidebar-border">
                    {user.roleName}
                  </span>
                ) : null}
              </span>
            </div>
          ) : null)}
      </div>
    </header>
  )
}

export { AppHeader }
