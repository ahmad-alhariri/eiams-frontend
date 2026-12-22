import { QueryClientProvider } from '@tanstack/react-query'
import { renderHook, waitFor } from '@testing-library/react'
import type { PropsWithChildren } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { authSessionQueryKey } from '@/modules/auth/services/session-lifecycle'
import { createQueryClient } from '@/shared/services/query.client'
import type { DocumentActionType } from '@/shared/documents/types/document-action.types'
import type { SessionResponse } from '@/modules/auth/types/session.types'
import { createSessionUser, createSessionRole, createSessionScope } from '@/test/msw/factories'
import {
  ACTION_PERMISSION_CODES,
  getActionPermissionCode,
  TRANSFER_POST_PERMISSION_CODE,
  useDocumentLifecyclePermissions,
} from '@/shared/documents/use-document-permissions'

/** Mutable session-scope mock; tests swap the effective permissionCodes. */
const activeSession = vi.hoisted(() => ({
  permissionCodes: ['document.view'] as readonly string[],
}))

const ALL_ACTIONS: readonly DocumentActionType[] = [
  'Edit',
  'Submit',
  'Post',
  'Reject',
  'Revise',
  'Cancel',
  'Reverse',
  'UploadAttachment',
  'DeleteAttachment',
]

function sessionWith(permissionCodes: readonly string[]): SessionResponse {
  return {
    user: createSessionUser({ firstName: 'أمين المستودع' }),
    role: createSessionRole(),
    activeScope: createSessionScope(),
    permissionCodes: [...permissionCodes],
  }
}

function createQueryWrapper() {
  const client = createQueryClient()
  client.setQueryData(authSessionQueryKey, sessionWith(activeSession.permissionCodes))
  const wrapper = ({ children }: PropsWithChildren) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  )
  return { client, wrapper }
}

afterEach(() => {
  activeSession.permissionCodes = ['document.view']
})

describe('document action → permission mapping', () => {
  it('covers every DocumentActionType with the backend permission vocabulary', () => {
    expect(Object.keys(ACTION_PERMISSION_CODES)).toEqual(ALL_ACTIONS)

    expect(getActionPermissionCode('Submit')).toBe('document.submit')
    expect(getActionPermissionCode('Post')).toBe('document.post')
    expect(getActionPermissionCode('Reject')).toBe('document.reject')
    expect(getActionPermissionCode('Revise')).toBe('document.revise')
    expect(getActionPermissionCode('Cancel')).toBe('document.cancel')
    expect(getActionPermissionCode('Reverse')).toBe('document.reverse')
    expect(getActionPermissionCode('Edit')).toBe('document.update')
    expect(getActionPermissionCode('UploadAttachment')).toBe('document.update')
    expect(getActionPermissionCode('DeleteAttachment')).toBe('document.update')
  })

  it('names the FQ12 Transfer opt-in code exactly as the backend catalog does', () => {
    expect(TRANSFER_POST_PERMISSION_CODE).toBe('document.transfer.post')
  })
})

describe('useDocumentLifecyclePermissions', () => {
  it('permits an action only under its mapped code', () => {
    activeSession.permissionCodes = ['document.view', 'document.submit']

    const { result } = renderHook(() => useDocumentLifecyclePermissions(), {
      wrapper: createQueryWrapper().wrapper,
    })

    expect(result.current.canView).toBe(true)
    expect(result.current.isActionPermitted('Submit')).toBe(true)
    for (const action of ALL_ACTIONS) {
      if (action !== 'Submit') {
        expect(result.current.isActionPermitted(action)).toBe(false)
      }
    }
    expect([...result.current.permittedActions]).toEqual(['Submit'])
  })

  it('denies every action when the session lacks document.view', () => {
    activeSession.permissionCodes = ['document.submit', 'document.post', 'document.update']

    const { result } = renderHook(() => useDocumentLifecyclePermissions(), {
      wrapper: createQueryWrapper().wrapper,
    })

    expect(result.current.canView).toBe(false)
    for (const action of ALL_ACTIONS) {
      expect(result.current.isActionPermitted(action)).toBe(false)
    }
    expect(result.current.permittedActions.size).toBe(0)
  })

  it('derives permittedActions from the effective document.* set', () => {
    activeSession.permissionCodes = [
      'document.view',
      'document.update',
      'document.cancel',
      'document.reverse',
    ]

    const { result } = renderHook(() => useDocumentLifecyclePermissions(), {
      wrapper: createQueryWrapper().wrapper,
    })

    expect([...result.current.permittedActions].sort()).toEqual([
      'Cancel',
      'DeleteAttachment',
      'Edit',
      'Reverse',
      'UploadAttachment',
    ])
    expect(result.current.isActionPermitted('Post')).toBe(false)
    expect(result.current.isActionPermitted('Submit')).toBe(false)
  })

  it('flips the gates when the active session scope changes', async () => {
    activeSession.permissionCodes = ['document.view', 'document.post']
    const { client, wrapper } = createQueryWrapper()

    const { result } = renderHook(() => useDocumentLifecyclePermissions(), { wrapper })
    expect(result.current.isActionPermitted('Post')).toBe(true)

    activeSession.permissionCodes = ['document.view']
    client.setQueryData(authSessionQueryKey, sessionWith(activeSession.permissionCodes))

    await waitFor(() => {
      expect(result.current.isActionPermitted('Post')).toBe(false)
      expect(result.current.isActionPermitted('Revise')).toBe(false)
      expect([...result.current.permittedActions]).toEqual([])
    })
  })

  it('permits Post for a Transfer document under the opt-in document.transfer.post', () => {
    activeSession.permissionCodes = ['document.view', 'document.transfer.post']

    const { result } = renderHook(() => useDocumentLifecyclePermissions('Transfer'), {
      wrapper: createQueryWrapper().wrapper,
    })

    expect(result.current.isActionPermitted('Post')).toBe(true)
    // The opt-in is Post-only: it grants nothing else.
    expect([...result.current.permittedActions]).toEqual(['Post'])
  })

  it('keeps the generic document.post path for Transfer documents', () => {
    activeSession.permissionCodes = ['document.view', 'document.post']

    const { result } = renderHook(() => useDocumentLifecyclePermissions('Transfer'), {
      wrapper: createQueryWrapper().wrapper,
    })

    expect(result.current.isActionPermitted('Post')).toBe(true)
  })

  it('does not widen non-transfer documents with document.transfer.post', () => {
    activeSession.permissionCodes = ['document.view', 'document.transfer.post']

    const issue = renderHook(() => useDocumentLifecyclePermissions('Issue'), {
      wrapper: createQueryWrapper().wrapper,
    })
    const untyped = renderHook(() => useDocumentLifecyclePermissions(), {
      wrapper: createQueryWrapper().wrapper,
    })

    expect(issue.result.current.isActionPermitted('Post')).toBe(false)
    expect([...issue.result.current.permittedActions]).toEqual([])
    expect(untyped.result.current.isActionPermitted('Post')).toBe(false)
  })

  it('hides Post for a Transfer document without document.post or document.transfer.post', () => {
    activeSession.permissionCodes = ['document.view']

    const { result } = renderHook(() => useDocumentLifecyclePermissions('Transfer'), {
      wrapper: createQueryWrapper().wrapper,
    })

    expect(result.current.isActionPermitted('Post')).toBe(false)
  })

  it('still requires document.view for the Transfer opt-in', () => {
    activeSession.permissionCodes = ['document.transfer.post']

    const { result } = renderHook(() => useDocumentLifecyclePermissions('Transfer'), {
      wrapper: createQueryWrapper().wrapper,
    })

    expect(result.current.canView).toBe(false)
    expect(result.current.isActionPermitted('Post')).toBe(false)
  })
})
