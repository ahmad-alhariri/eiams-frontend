import { describe, expect, it } from 'vitest'

import {
  LOADING_TRANSFER_DESTINATION_LABEL_AR,
  resolveTransferDestinationLabel,
  UNRESOLVED_TRANSFER_DESTINATION_LABEL_AR,
} from './transfer-destination-label'

const DESTINATION_ID = '44444444-4444-4444-8444-444444444402'
const OTHER_DESTINATION_ID = '55555555-5555-4555-8555-555555555503'
const DESTINATION_NAME = 'مستودع الفرع الشمالي'
const DESTINATIONS = [{ id: DESTINATION_ID, name: DESTINATION_NAME, code: 'WD-02' }]

describe('resolveTransferDestinationLabel', () => {
  it('names a destination present in the authorized list', () => {
    expect(resolveTransferDestinationLabel(DESTINATIONS, DESTINATION_ID, false)).toEqual({
      label: DESTINATION_NAME,
      resolved: true,
    })
  })

  it('falls back neutrally when the id is absent from the loaded list', () => {
    expect(resolveTransferDestinationLabel(DESTINATIONS, OTHER_DESTINATION_ID, false)).toEqual({
      label: UNRESOLVED_TRANSFER_DESTINATION_LABEL_AR,
      resolved: false,
    })
    expect(resolveTransferDestinationLabel([], DESTINATION_ID, false).label).toBe(
      UNRESOLVED_TRANSFER_DESTINATION_LABEL_AR,
    )
    // A failed read has no data either: same neutral fallback, no UUID.
    expect(resolveTransferDestinationLabel(undefined, DESTINATION_ID, false).label).toBe(
      UNRESOLVED_TRANSFER_DESTINATION_LABEL_AR,
    )
  })

  it('shows the loading placeholder while the list is pending', () => {
    expect(resolveTransferDestinationLabel(undefined, DESTINATION_ID, true)).toEqual({
      label: LOADING_TRANSFER_DESTINATION_LABEL_AR,
      resolved: false,
    })
  })

  it('never returns the raw destination id in any state', () => {
    const states = [
      resolveTransferDestinationLabel(undefined, DESTINATION_ID, true),
      resolveTransferDestinationLabel(undefined, DESTINATION_ID, false),
      resolveTransferDestinationLabel(DESTINATIONS, OTHER_DESTINATION_ID, false),
    ]
    for (const { label } of states) {
      expect(label).not.toBe(DESTINATION_ID)
      expect(label).not.toBe(OTHER_DESTINATION_ID)
    }
  })
})
