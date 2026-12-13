import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { CardTitle } from '@/shared/ui/card'

describe('CardTitle', () => {
  it('renders a div by default so existing cards keep their markup', () => {
    render(<CardTitle>بطاقة عادية</CardTitle>)

    const title = screen.getByText('بطاقة عادية')
    expect(title.tagName).toBe('DIV')
    expect(title).toHaveAttribute('data-slot', 'card-title')
    expect(screen.queryByRole('heading', { name: 'بطاقة عادية' })).not.toBeInTheDocument()
  })

  it('renders the requested heading element when `as` is a heading tag', () => {
    render(<CardTitle as="h3">عنوان قسم</CardTitle>)

    const heading = screen.getByRole('heading', { level: 3, name: 'عنوان قسم' })
    expect(heading.tagName).toBe('H3')
    expect(heading).toHaveAttribute('data-slot', 'card-title')
    expect(heading).toHaveClass('text-lg', 'font-semibold')
  })
})
