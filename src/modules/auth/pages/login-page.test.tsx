import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { HttpResponse, http } from 'msw'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { AppProviders } from '@/app/providers/app-providers'
import LoginPage from '@/modules/auth/pages/login-page'
import { useAuthSessionStore } from '@/modules/auth/store/auth-session.store'
import type { AuthTokenResponse } from '@/modules/auth/types/session.types'
import { activeOrganizationQueryKey } from '@/modules/organization/hooks/use-active-organization'
import { queryClient } from '@/shared/services/query.client'
import {
  createOrganization,
  createSessionRole,
  createSessionScope,
  createSessionUser,
} from '@/test/msw/factories'
import { errJson, okJson } from '@/test/msw/envelope'
import { server } from '@/test/msw/server'

const loginResponse: AuthTokenResponse = {
  accessToken: 'in-memory-login-token',
  expiresInSeconds: 300,
  session: {
    user: createSessionUser({ firstName: 'أمين المستودع' }),
    role: createSessionRole(),
    activeScope: createSessionScope(),
    permissionCodes: ['document.create'],
  },
}

const defaultInstallLogin = useAuthSessionStore.getState().installLogin

function renderLoginPage() {
  return render(
    <AppProviders>
      <LoginPage />
    </AppProviders>,
  )
}

describe('LoginPage', () => {
  beforeEach(() => {
    useAuthSessionStore.setState({
      installLogin: defaultInstallLogin,
      status: 'unauthenticated',
    })
  })

  it('shows Arabic accessible labels and validates the contract password minimum inline', async () => {
    const user = userEvent.setup()
    renderLoginPage()

    const username = screen.getByRole('textbox', { name: 'اسم المستخدم' })
    const password = screen.getByLabelText('كلمة المرور')
    expect(password).toHaveAttribute('type', 'password')
    expect(password).toHaveAttribute('autocomplete', 'current-password')

    await user.type(username, 'warehouse.keeper')
    await user.type(password, '1234567')
    await user.click(screen.getByRole('button', { name: 'تسجيل الدخول' }))

    expect(
      await screen.findByText('يجب أن تتكون كلمة المرور من 8 محارف على الأقل.'),
    ).toBeInTheDocument()
    expect(password).toHaveAttribute('aria-invalid', 'true')
  })

  it('submits unchanged credentials through MSW and hands the response only to installLogin', async () => {
    const user = userEvent.setup()
    const installLogin = vi.fn()
    useAuthSessionStore.setState({ installLogin })
    let received: unknown = null

    server.use(
      http.post('/api/v1/auth/login', async ({ request }) => {
        received = await request.json()
        return okJson(loginResponse)
      }),
    )
    renderLoginPage()

    await user.type(screen.getByRole('textbox', { name: 'اسم المستخدم' }), ' warehouse.keeper ')
    await user.type(screen.getByLabelText('كلمة المرور'), ' password ')
    await user.click(screen.getByRole('button', { name: 'تسجيل الدخول' }))

    await waitFor(() => {
      expect(installLogin).toHaveBeenCalledWith(loginResponse)
    })
    expect(received).toEqual({ username: ' warehouse.keeper ', password: ' password ' })
    expect(screen.getByLabelText(/./u, { selector: 'input[type="password"]' })).toHaveValue('')
  })

  it('locks credential fields and exposes a busy submit state while the login mutation is pending', async () => {
    const user = userEvent.setup()
    let resolveLogin: (() => void) | undefined
    server.use(
      http.post('/api/v1/auth/login', async () => {
        await new Promise<void>((resolve) => {
          resolveLogin = resolve
        })
        return okJson(loginResponse)
      }),
    )
    renderLoginPage()

    const username = screen.getByRole('textbox', { name: 'اسم المستخدم' })
    const password = screen.getByLabelText('كلمة المرور')
    const submit = screen.getByRole('button', { name: 'تسجيل الدخول' })
    await user.type(username, 'warehouse.keeper')
    await user.type(password, 'password')
    await user.click(submit)

    await waitFor(() => {
      expect(resolveLogin).toBeDefined()
      expect(submit).toHaveAttribute('aria-busy', 'true')
    })
    expect(username).toBeDisabled()
    expect(password).toBeDisabled()

    resolveLogin?.()
    await waitFor(() => expect(submit).not.toHaveAttribute('aria-busy', 'true'))
  })

  it('shows one alert for a 404 login failure without a duplicate inline message', async () => {
    const user = userEvent.setup()
    // Neutral 404 USERS_NOT_FOUND: the wire carries no Arabic and no field copy,
    // so the UI resolves its own governed message and keeps the credential fields.
    server.use(
      http.post('/api/v1/auth/login', () =>
        errJson(404, {
          code: 'USERS_NOT_FOUND',
          message: 'User not found.',
          details: { password: ['invalid'] },
        }),
      ),
    )
    renderLoginPage()

    await user.type(screen.getByRole('textbox', { name: 'اسم المستخدم' }), 'warehouse.keeper')
    await user.type(screen.getByLabelText('كلمة المرور'), 'password')
    await user.click(screen.getByRole('button', { name: 'تسجيل الدخول' }))

    await waitFor(() => {
      expect(document.querySelector('[data-slot="toast-title"]')).toHaveTextContent(
        'لم يتم العثور على البيانات المطلوبة.',
      )
    })
    // Exactly one error surface: the toast. The same feedback must not also be
    // mapped onto a credential field (a second visible and announced message).
    expect(screen.getAllByRole('alert')).toHaveLength(1)
    expect(document.querySelectorAll('[data-slot="toast-title"]')).toHaveLength(1)
    expect(document.querySelector('[data-slot="form-message"]')).toBeNull()
  })

  it('shows a single alert when a 400 validation failure names a credential field', async () => {
    const user = userEvent.setup()
    // The reported live failure: 400 VALIDATION_GENERAL with a field in details.
    // Both the toast and the inline field mapping resolved to the same approved
    // Arabic string, so it rendered twice (role=alert + aria-live field message).
    server.use(
      http.post('/api/v1/auth/login', () =>
        errJson(400, {
          code: 'VALIDATION_GENERAL',
          message: 'One or more validation errors occurred.',
          details: { password: ['invalid'] },
        }),
      ),
    )
    renderLoginPage()

    await user.type(screen.getByRole('textbox', { name: 'اسم المستخدم' }), 'warehouse.keeper')
    await user.type(screen.getByLabelText('كلمة المرور'), 'password')
    await user.click(screen.getByRole('button', { name: 'تسجيل الدخول' }))

    await waitFor(() => {
      expect(screen.getAllByRole('alert')).toHaveLength(1)
    })
    expect(screen.getByRole('alert')).toHaveTextContent('تعذر تنفيذ الطلب. راجع البيانات المدخلة.')
    expect(document.querySelectorAll('[data-slot="toast-title"]')).toHaveLength(1)
    expect(document.querySelector('[data-slot="form-message"]')).toBeNull()
  })

  it('reports a network failure through the shared Arabic error normalizer', async () => {
    const user = userEvent.setup()
    server.use(http.post('/api/v1/auth/login', () => HttpResponse.error()))
    renderLoginPage()

    await user.type(screen.getByRole('textbox', { name: 'اسم المستخدم' }), 'warehouse.keeper')
    await user.type(screen.getByLabelText('كلمة المرور'), 'password')
    await user.click(screen.getByRole('button', { name: 'تسجيل الدخول' }))

    await waitFor(() => {
      expect(document.querySelector('[data-slot="toast-title"]')).toHaveTextContent(
        'تعذر الاتصال بالخدمة',
      )
    })
  })

  it('shows the org-record brand on the logged-out page with ONE public call and no protected calls', async () => {
    // Login diagram card #7: the brand must render from the organization record
    // on the anonymous surface, without GET /organizations (401 → /auth/refresh).
    queryClient.removeQueries({ queryKey: activeOrganizationQueryKey })
    const brand = createOrganization().name
    let brandCalls = 0
    let organizationsCalls = 0
    let refreshCalls = 0
    server.use(
      http.get('/api/v1/organization-brand', () => {
        brandCalls += 1
        return okJson({ name: brand })
      }),
      http.get('/api/v1/organizations', () => {
        organizationsCalls += 1
        return errJson(401, { code: 'AUTHENTICATION_REQUIRED', message: 'Unauthorized.' })
      }),
      http.post('/api/v1/auth/refresh', () => {
        refreshCalls += 1
        return errJson(400, {
          code: 'USERS_INVALID_REFRESH_TOKEN',
          message: 'Invalid refresh token.',
        })
      }),
    )

    const { container } = renderLoginPage()

    expect(await screen.findByText(brand)).toBeInTheDocument()
    expect(brandCalls).toBe(1)
    expect(organizationsCalls).toBe(0)
    expect(refreshCalls).toBe(0)
    expect(container.querySelector('main')).toHaveAttribute('dir', 'rtl')
  })
})
