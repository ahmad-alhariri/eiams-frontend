import { http } from 'msw'
import { describe, expect, it } from 'vitest'

import {
  recheckCreationMaterials,
  searchCreationMaterials,
} from '@/shared/documents/creation-materials'
import { okJson, okPageJson } from '@/test/msw/envelope'
import { wireMaterial } from '@/test/msw/catalog-wire-fixtures'
import { server } from '@/test/msw/server'

const BASE = '/api/v1/warehouse-documents/creation-materials'
const context = {
  warehouseId: 'warehouse-1',
  documentType: 'Transfer' as const,
  creationFlow: 'CompleteDraft' as const,
}

describe('creation material transport contract', () => {
  it('uses required context and paged search query parameters', async () => {
    let query: URLSearchParams | undefined
    server.use(
      http.get(BASE, ({ request }) => {
        query = new URL(request.url).searchParams
        return okPageJson([wireMaterial({ id: 'material-1' })])
      }),
    )

    const page = await searchCreationMaterials(context, ' bolt ')
    expect(page.items).toHaveLength(1)
    expect(Object.fromEntries(query ?? [])).toEqual({
      warehouseId: 'warehouse-1',
      documentType: 'Transfer',
      creationFlow: 'CompleteDraft',
      search: 'bolt',
      page: '1',
      pageSize: '20',
    })
  })

  it('rechecks only context plus materialIds and enforces 100 distinct ids', async () => {
    let query: URLSearchParams | undefined
    let body: unknown
    server.use(
      http.post(`${BASE}/recheck`, async ({ request }) => {
        query = new URL(request.url).searchParams
        body = await request.json()
        return okJson([wireMaterial({ id: 'material-1' })])
      }),
    )

    await recheckCreationMaterials(context, ['material-1'])
    expect(Object.fromEntries(query ?? [])).toEqual({
      warehouseId: 'warehouse-1',
      documentType: 'Transfer',
      creationFlow: 'CompleteDraft',
    })
    expect(body).toEqual({ materialIds: ['material-1'] })
    await expect(
      recheckCreationMaterials(
        context,
        Array.from({ length: 101 }, (_, index) => `id-${index}`),
      ),
    ).rejects.toThrow(/at most 100 distinct ids/)
    await expect(recheckCreationMaterials(context, ['same', 'same'])).rejects.toThrow(
      /distinct ids/,
    )
  })
})
