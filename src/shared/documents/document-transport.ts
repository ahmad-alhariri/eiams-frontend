import type { ApiPage } from '@/shared/api/api-contracts'
import type { ApiTransport } from '@/shared/api/api-transport'
import { apiTransport } from '@/shared/api/transport'
import { toWireOneBasedPaginationParams } from '@/shared/api/pagination'
import {
  createIdempotencyKey,
  IDEMPOTENCY_KEY_HEADER,
  withIdempotencyKey,
  type IdempotentRequest,
} from '@/shared/services/mutation-safety'
import type {
  CompleteDraftRequest,
  CreateDocumentRequest,
  DocumentLifecycleHistory,
  DocumentPolicy,
  ListWarehouseDocumentsQuery,
  PostDocumentResponse,
  ReasonedDocumentActionRequest,
  ResourceIdResponse,
  TransferDestinationResponse,
  UpdatePaperReferenceRequest,
  UpsertTransferInfoRequest,
  Uuid,
  VersionedDocumentActionRequest,
  WarehouseDocumentDetails,
  WarehouseDocumentSummary,
} from '@/shared/documents/types/document-wire.types'

const DOCUMENTS_PATH = '/warehouse-documents'
const DOCUMENT_PATH = '/warehouse-documents/{documentId}'
const DOCUMENT_SUBMIT_PATH = '/warehouse-documents/{documentId}/submit'
const DOCUMENT_POST_PATH = '/warehouse-documents/{documentId}/post'
const DOCUMENT_REJECT_PATH = '/warehouse-documents/{documentId}/reject'
const DOCUMENT_CANCEL_PATH = '/warehouse-documents/{documentId}/cancel'
const DOCUMENT_RETURN_TO_DRAFT_PATH = '/warehouse-documents/{documentId}/return-to-draft'
const DOCUMENT_REVERSALS_PATH = '/warehouse-documents/{documentId}/reversals'
const DOCUMENT_HISTORY_PATH = '/warehouse-documents/{documentId}/history'
const DOCUMENT_POLICY_PATH = '/warehouse-documents/{documentId}/policy'
const DOCUMENT_TRANSFER_DESTINATIONS_PATH =
  '/warehouse-documents/{documentId}/transfer-destinations'
const DOCUMENT_PAPER_REFERENCE_PATH = '/warehouse-documents/{documentId}/paper-reference'
const DOCUMENT_TRANSFER_INFO_PATH = '/warehouse-documents/{documentId}/transfer-info'
const DOCUMENTS_COMPLETE_DRAFT_PATH = '/warehouse-documents/complete-draft'

function pathWithDocumentId(path: string, documentId: Uuid): string {
  return path.replace('{documentId}', encodeURIComponent(documentId))
}

/**
 * Optional filters are spread conditionally so an unset filter never leaks an
 * `undefined` key onto the wire, which would otherwise reach the model binder
 * as a supplied-but-empty parameter.
 */
function toQueryParams(query: ListWarehouseDocumentsQuery) {
  return {
    ...(query.documentStatus === undefined ? {} : { documentStatus: query.documentStatus }),
    ...(query.documentType === undefined ? {} : { documentType: query.documentType }),
    ...(query.fromDateUtc === undefined ? {} : { fromDateUtc: query.fromDateUtc }),
    ...(query.paperDocumentNumber === undefined
      ? {}
      : { paperDocumentNumber: query.paperDocumentNumber }),
    ...(query.siteId === undefined ? {} : { siteId: query.siteId }),
    ...(query.systemReferenceNumber === undefined
      ? {}
      : { systemReferenceNumber: query.systemReferenceNumber }),
    ...(query.toDateUtc === undefined ? {} : { toDateUtc: query.toDateUtc }),
    ...(query.warehouseId === undefined ? {} : { warehouseId: query.warehouseId }),
    ...toWireOneBasedPaginationParams(query),
  }
}

function versionOnly(rowVersion: number): VersionedDocumentActionRequest {
  return { expectedRowVersion: rowVersion }
}

function reasoned(rowVersion: number, reason: string): ReasonedDocumentActionRequest {
  return { expectedRowVersion: rowVersion, reason }
}

export interface DocumentService {
  listDocuments: (
    query: Readonly<ListWarehouseDocumentsQuery>,
  ) => Promise<ApiPage<WarehouseDocumentSummary>>
  getDocument: (documentId: Uuid) => Promise<WarehouseDocumentDetails>
  /**
   * Creates an empty document. The route answers `201 { id }` and nothing
   * else, so a caller that needs the created row must follow with `getDocument`.
   */
  createDocument: (request: Readonly<CreateDocumentRequest>) => Promise<Uuid>
  /**
   * Creates a document together with its lines and petal details in one
   * idempotent write, and answers the whole detail read. This is the route a
   * form that saves lines must use.
   */
  completeDraft: (
    request: Readonly<CompleteDraftRequest>,
    idempotentRequest: IdempotentRequest,
  ) => Promise<WarehouseDocumentDetails>
  updatePaperReference: (
    documentId: Uuid,
    request: Readonly<UpdatePaperReferenceRequest>,
  ) => Promise<void>
  /**
   * Creates or updates the TransferInfo petal of a Draft through
   * `PUT /warehouse-documents/{documentId}/transfer-info`. The body is exactly
   * `{ destinationWarehouseId, transferReason, expectedRowVersion }`; the
   * route answers `EmptyResponse`, so callers re-read the detail.
   */
  upsertTransferInfo: (
    documentId: Uuid,
    request: Readonly<UpsertTransferInfoRequest>,
  ) => Promise<void>
  getDocumentHistory: (documentId: Uuid) => Promise<DocumentLifecycleHistory>
  getDocumentPolicy: (documentId: Uuid) => Promise<DocumentPolicy>
  /**
   * Active same-site sibling destinations of a Transfer document's source
   * warehouse (the source itself is excluded by the server). Authorization is
   * source-scoped, so this is the only list the destination picker may offer.
   */
  getTransferDestinations: (documentId: Uuid) => Promise<readonly TransferDestinationResponse[]>
  submitDocument: (
    documentId: Uuid,
    rowVersion: number,
    idempotentRequest: IdempotentRequest,
  ) => Promise<void>
  postDocument: (
    documentId: Uuid,
    rowVersion: number,
    idempotentRequest: IdempotentRequest,
  ) => Promise<PostDocumentResponse>
  returnToDraft: (
    documentId: Uuid,
    rowVersion: number,
    reason: string,
    idempotentRequest: IdempotentRequest,
  ) => Promise<void>
  rejectDocument: (
    documentId: Uuid,
    rowVersion: number,
    reason: string,
    idempotentRequest: IdempotentRequest,
  ) => Promise<void>
  cancelDocument: (
    documentId: Uuid,
    rowVersion: number,
    reason: string,
    idempotentRequest: IdempotentRequest,
  ) => Promise<void>
  /**
   * Creates the compensating document. The request carries the version the
   * user was shown and the confirmed reason, and the route answers `201 { id }`
   * for the NEW document; the caller must re-read the original to observe it
   * becoming Reversed.
   */
  reverseDocument: (
    documentId: Uuid,
    rowVersion: number,
    reason: string,
    idempotentRequest: IdempotentRequest,
  ) => Promise<Uuid>
}

/**
 * Contract-only warehouse-document transport. The API remains authoritative
 * for workflow state, policy evaluation, and optimistic-concurrency conflicts.
 */
export function createDocumentService(transport: ApiTransport): DocumentService {
  /**
   * Lifecycle actions answer `EmptyResponse`, so the only honest result is the
   * acknowledgement: the server carries no post-action state and inventing a
   * local transition would show an event that never happened. Callers re-read
   * the document, policy and history instead.
   */
  const executeEmptyAction = async (
    path: string,
    request: VersionedDocumentActionRequest | ReasonedDocumentActionRequest,
    idempotentRequest: IdempotentRequest,
  ): Promise<void> => {
    await transport.requestEmpty({
      path,
      method: 'POST',
      body: request,
      headers: { [IDEMPOTENCY_KEY_HEADER]: idempotentRequest.idempotencyKey },
    })
  }

  return {
    async listDocuments(query) {
      return transport.requestPage<WarehouseDocumentSummary>({
        path: DOCUMENTS_PATH,
        method: 'GET',
        query: toQueryParams(query),
      })
    },
    async getDocument(documentId) {
      return transport.request<WarehouseDocumentDetails>({
        path: pathWithDocumentId(DOCUMENT_PATH, documentId),
        method: 'GET',
      })
    },
    async createDocument(request) {
      const idempotentRequest = withIdempotencyKey(createIdempotencyKey())
      const created = await transport.request<ResourceIdResponse>({
        path: DOCUMENTS_PATH,
        method: 'POST',
        body: request,
        headers: { [IDEMPOTENCY_KEY_HEADER]: idempotentRequest.idempotencyKey },
      })
      return created.id
    },
    async completeDraft(request, idempotentRequest) {
      return transport.request<WarehouseDocumentDetails, CompleteDraftRequest>({
        path: DOCUMENTS_COMPLETE_DRAFT_PATH,
        method: 'POST',
        body: request,
        headers: { [IDEMPOTENCY_KEY_HEADER]: idempotentRequest.idempotencyKey },
      })
    },
    async updatePaperReference(documentId, request) {
      await transport.requestEmpty({
        path: pathWithDocumentId(DOCUMENT_PAPER_REFERENCE_PATH, documentId),
        method: 'PUT',
        body: request,
      })
    },
    async upsertTransferInfo(documentId, request) {
      await transport.requestEmpty({
        path: pathWithDocumentId(DOCUMENT_TRANSFER_INFO_PATH, documentId),
        method: 'PUT',
        body: request,
      })
    },
    async getDocumentHistory(documentId) {
      return transport.request<DocumentLifecycleHistory>({
        path: pathWithDocumentId(DOCUMENT_HISTORY_PATH, documentId),
        method: 'GET',
      })
    },
    async getDocumentPolicy(documentId) {
      return transport.request<DocumentPolicy>({
        path: pathWithDocumentId(DOCUMENT_POLICY_PATH, documentId),
        method: 'GET',
      })
    },
    async getTransferDestinations(documentId) {
      return transport.request<TransferDestinationResponse[]>({
        path: pathWithDocumentId(DOCUMENT_TRANSFER_DESTINATIONS_PATH, documentId),
        method: 'GET',
      })
    },
    async submitDocument(documentId, rowVersion, idempotentRequest) {
      return executeEmptyAction(
        pathWithDocumentId(DOCUMENT_SUBMIT_PATH, documentId),
        versionOnly(rowVersion),
        idempotentRequest,
      )
    },
    async postDocument(documentId, rowVersion, idempotentRequest) {
      return transport.request<PostDocumentResponse, VersionedDocumentActionRequest>({
        path: pathWithDocumentId(DOCUMENT_POST_PATH, documentId),
        method: 'POST',
        body: versionOnly(rowVersion),
        headers: { [IDEMPOTENCY_KEY_HEADER]: idempotentRequest.idempotencyKey },
      })
    },
    async returnToDraft(documentId, rowVersion, reason, idempotentRequest) {
      return executeEmptyAction(
        pathWithDocumentId(DOCUMENT_RETURN_TO_DRAFT_PATH, documentId),
        reasoned(rowVersion, reason),
        idempotentRequest,
      )
    },
    async rejectDocument(documentId, rowVersion, reason, idempotentRequest) {
      return executeEmptyAction(
        pathWithDocumentId(DOCUMENT_REJECT_PATH, documentId),
        reasoned(rowVersion, reason),
        idempotentRequest,
      )
    },
    async cancelDocument(documentId, rowVersion, reason, idempotentRequest) {
      return executeEmptyAction(
        pathWithDocumentId(DOCUMENT_CANCEL_PATH, documentId),
        reasoned(rowVersion, reason),
        idempotentRequest,
      )
    },
    async reverseDocument(documentId, rowVersion, reason, idempotentRequest) {
      const reversal = await transport.request<ResourceIdResponse, ReasonedDocumentActionRequest>({
        path: pathWithDocumentId(DOCUMENT_REVERSALS_PATH, documentId),
        method: 'POST',
        body: reasoned(rowVersion, reason),
        headers: { [IDEMPOTENCY_KEY_HEADER]: idempotentRequest.idempotencyKey },
      })
      return reversal.id
    },
  }
}

export const documentService = createDocumentService(apiTransport)
