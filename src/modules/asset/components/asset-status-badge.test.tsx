import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { AssetStatusBadge } from '@/modules/asset/components/asset-status-badge'
import { ASSET_STATUSES, ASSET_STATUS_LABELS_AR } from '@/modules/asset/asset-status-labels'

/**
 * FQ16-17 (ع8): the live enum has SIX states, and every one of them must show
 * a real Arabic label. `Cancelled` is a settled registry state, so it renders
 * through the shared registry with its destructive tone; `Unknown` is the
 * server's fallback and is rendered explicitly by the module badge.
 */
describe('AssetStatusBadge', () => {
  it.each(ASSET_STATUSES)('renders the Arabic label of %s', (status) => {
    render(<AssetStatusBadge status={status} />)

    expect(screen.getByText(ASSET_STATUS_LABELS_AR[status])).toBeInTheDocument()
  })

  it('maps Cancelled explicitly to its Arabic label and destructive tone', () => {
    render(<AssetStatusBadge status="Cancelled" />)

    const badge = screen.getByText(ASSET_STATUS_LABELS_AR.Cancelled)
    expect(badge).toHaveTextContent('ملغى التسجيل')
    expect(badge).toHaveAttribute('data-status', 'Cancelled')
    expect(badge).toHaveClass('bg-destructive')
  })

  it('renders Unknown with the module label instead of a generic fallback', () => {
    render(<AssetStatusBadge status="Unknown" />)

    const badge = screen.getByText(ASSET_STATUS_LABELS_AR.Unknown)
    expect(badge).toHaveAttribute('data-status', 'Unknown')
    expect(badge).toHaveClass('border-border')
  })
})
