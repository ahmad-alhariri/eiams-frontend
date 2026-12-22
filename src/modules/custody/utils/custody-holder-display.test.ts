import { describe, expect, it } from 'vitest'

import {
  custodyHolderTypeLabelAr,
  formatCustodyHolder,
  HOLDER_TYPE_LABELS_AR,
  UNKNOWN_HOLDER_TYPE_LABEL_AR,
} from './custody-holder-display'

const HOLDER_ID = '3f2a9b1c-1234-5678-9abc-def012345678'

describe('formatCustodyHolder', () => {
  it('shows the Arabic type and the resolved name when the payload carries one', () => {
    const holder = formatCustodyHolder({
      holderType: 'Employee',
      holderId: HOLDER_ID,
      holderDisplayName: 'أحمد الحريري',
    })

    expect(holder.label).toBe('أحمد الحريري')
    expect(holder.secondary).toBe('موظف')
    expect(holder.title).toBe(HOLDER_ID)
  })

  it('shows the Arabic type with a shortened identifier when no name is carried', () => {
    const holder = formatCustodyHolder({
      holderType: 'OrganizationalUnit',
      holderId: HOLDER_ID,
    })

    expect(holder.label).toBe('وحدة تنظيمية')
    expect(holder.secondary).toBe('3F2A9B1C…')
    // The full value belongs only in `title`.
    expect(holder.title).toBe(HOLDER_ID)
    expect(holder.label).not.toContain(HOLDER_ID)
    expect(holder.secondary).not.toContain(HOLDER_ID)
  })

  it('falls back to an Arabic word for an unknown holder type', () => {
    const holder = formatCustodyHolder({ holderType: 'SomethingNew', holderId: HOLDER_ID })

    expect(holder.label).toBe(UNKNOWN_HOLDER_TYPE_LABEL_AR)
    expect(custodyHolderTypeLabelAr('SomethingNew')).toBe(UNKNOWN_HOLDER_TYPE_LABEL_AR)
    // The raw wire value never reaches the operator.
    expect(holder.label).not.toContain('SomethingNew')
    expect(holder.secondary).not.toContain('SomethingNew')
  })

  it('never renders a colon-prefixed English type or a full GUID in label/secondary', () => {
    const inputs = [
      { holderType: 'Employee', holderId: HOLDER_ID },
      { holderType: 'OrganizationalUnit', holderId: HOLDER_ID },
      { holderType: 'Employee', holderId: HOLDER_ID, holderDisplayName: 'اسم الحائز' },
      { holderType: 'OrgUnit', holderId: HOLDER_ID },
    ]

    for (const input of inputs) {
      const holder = formatCustodyHolder(input)
      const visible = `${holder.label} ${holder.secondary ?? ''}`
      expect(visible).not.toMatch(/Employee:|OrgUnit:|OrganizationalUnit:/)
      expect(visible).not.toContain(HOLDER_ID)
    }
  })

  it('treats the server `Unknown` sentinel as no name and falls back to the short id', () => {
    const holder = formatCustodyHolder({
      holderType: 'Site',
      holderId: HOLDER_ID,
      holderDisplayName: 'Unknown',
    })

    expect(holder.label).toBe('موقع')
    expect(holder.secondary).toBe('3F2A9B1C…')
  })

  it('renders an em dash for a missing holder', () => {
    expect(formatCustodyHolder(null)).toEqual({ label: '—' })
    expect(formatCustodyHolder(undefined)).toEqual({ label: '—' })
    expect(formatCustodyHolder({ holderType: null, holderId: null })).toEqual({ label: '—' })
  })

  it('keeps the holder type when identity fields are masked', () => {
    expect(
      formatCustodyHolder({
        holderType: 'Employee',
        holderId: null,
        holderDisplayName: null,
      }),
    ).toEqual({ label: HOLDER_TYPE_LABELS_AR.Employee })
  })

  it('reuses the transfer dialog holder-type wording', () => {
    expect(HOLDER_TYPE_LABELS_AR).toEqual({
      Employee: 'موظف',
      OrganizationalUnit: 'وحدة تنظيمية',
      Site: 'موقع',
      External: 'جهة خارجية',
    })
  })
})
