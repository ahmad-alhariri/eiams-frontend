import type { PermissionCode } from '@/config/permissions'

/**
 * Application route constants + guard metadata (D-RBAC-01).
 *
 * Canonical source: docs/route-permission-scope-matrix.md. Every path below
 * carries the permission guard that a protected route must enforce via
 * `usePermission`/`RequireAuth` — never invent codes outside the typed
 * PermissionCode vocabulary. Pages arrive incrementally per epic; the lazy
 * registry in @/config/route-registry wires only implemented pages.
 */

export const ROUTE_PATHS = {
  /** Auth (public until e06 lands). */
  login: '/login',
  /** Dashboard. */
  dashboard: '/',
  /** Session account pages (ui-design 4.2 dropdown; declared, placeholder content). */
  profile: '/profile',
  settings: '/settings',
  /** Catalog. */
  catalogDomains: '/catalog/domains',
  catalogCategories: '/catalog/categories',
  catalogFamilies: '/catalog/families',
  catalogMaterials: '/catalog/materials',
  catalogMaterialDetail: '/catalog/materials/:materialId',
  catalogUnits: '/catalog/units',
  /** Organization. */
  organizationOrganizations: '/organization/organizations',
  organizationSites: '/organization/sites',
  organizationSiteDetail: '/organization/sites/:siteId',
  organizationOrgUnits: '/organization/org-units',
  organizationEmployees: '/organization/employees',
  organizationEmployeeDetail: '/organization/employees/:employeeId',
  organizationExternalParties: '/organization/external-parties',
  /** Warehouses. */
  warehouses: '/warehouses',
  warehouseDetail: '/warehouses/:warehouseId',
  /** Inventory. */
  inventoryBalances: '/inventory/balances',
  inventoryBalanceReconciliation: '/inventory/balances/reconciliation',
  inventoryBalanceDetail: '/inventory/balances/:balanceId',
  inventoryMovements: '/inventory/movements',
  inventoryMovementDetail: '/inventory/movements/:movementId',
  /** Documents (spine + petals). */
  documentReceiving: '/documents/receiving',
  documentReceivingNew: '/documents/receiving/new',
  documentReceivingDetail: '/documents/receiving/:documentId',
  documentIssue: '/documents/issue',
  documentIssueNew: '/documents/issue/new',
  documentIssueDetail: '/documents/issue/:documentId',
  documentTransfer: '/documents/transfer',
  documentTransferNew: '/documents/transfer/new',
  documentTransferDetail: '/documents/transfer/:documentId',
  documentOpening: '/documents/opening',
  documentOpeningNew: '/documents/opening/new',
  documentOpeningDetail: '/documents/opening/:documentId',
  documentReturn: '/documents/return',
  documentReturnNew: '/documents/return/new',
  documentReturnDetail: '/documents/return/:documentId',
  /** Adjustments. */
  adjustments: '/adjustments',
  adjustmentNew: '/adjustments/new',
  /** Asset disposal flow (D-ADJ-01 terminal single-asset entry point). */
  assetDisposalNew: '/adjustments/disposal/new',
  adjustmentDetail: '/adjustments/:adjustmentId',
  /** Inventory counts. */
  counts: '/counts',
  countNew: '/counts/new',
  countDetail: '/counts/:countId',
  /** Assets & custody. */
  assets: '/assets',
  assetDetail: '/assets/:assetId',
  assetCustodyHistory: '/assets/:assetId/custody',
  custodyPending: '/custody/pending',
  custodyActive: '/custody/register',
  custodyDetail: '/custody/:custodyId',
  /** Audit & reports. */
  audit: '/audit',
  reports: '/reports',
  /** Admin. */
  adminUsers: '/admin/users',
  adminUserDetail: '/admin/users/:userId',
  adminRoles: '/admin/roles',
  adminRoleDetail: '/admin/roles/:roleId',
  /** Dev-only component gallery (never in production bundles). */
  devGallery: '/dev/gallery',
  /** Unlisted URLs — route to not-found, never to a permission experiment. */
  notFound: '/not-found',
} as const

export type RouteKey = keyof typeof ROUTE_PATHS

export type RouteGroup =
  | 'auth'
  | 'dashboard'
  | 'account'
  | 'catalog'
  | 'organization'
  | 'warehouses'
  | 'inventory'
  | 'documents'
  | 'adjustments'
  | 'counts'
  | 'assets-custody'
  | 'audit'
  | 'reports'
  | 'admin'
  | 'dev'
  | 'system'

export interface RouteMeta {
  /** Arabic label used by breadcrumbs and document titles (never English). */
  labelAr: string
  group: RouteGroup
  /** Required guards — user must hold every listed code. */
  permissions?: readonly PermissionCode[]
  /** Alternative guards — user must hold at least one listed code. */
  permissionAny?: readonly PermissionCode[]
  /** True for login/scope/auth-only routes. */
  public?: boolean
  /** True for the dev-only gallery. */
  devOnly?: boolean
  /** Parent route key used to build breadcrumbs. */
  parent?: RouteKey
}

type RouteMetaMap = Record<RouteKey, RouteMeta>

/**
 * "Any operational view" capability set (D-RBAC-01). Extracted from the
 * dashboard's inline list so it has one named definition. It deliberately
 * excludes the admin structural codes, so a SYSTEM_ADMIN still needs one
 * operational read (they hold `catalog.view`) to reach these surfaces.
 *
 * It is applied to the dashboard and to the per-user account pages alike. The
 * account pages could arguably be reachable by a fully-revoked session, but the
 * repository's convention — asserted in `routes.test.ts`, in the RBAC
 * route-guard matrix, and in the sidebar nav model — is that EVERY protected
 * route declares guard metadata, and inventing an exception here would either
 * weaken that convention or require a new concept for no real benefit: the
 * pages are placeholders, and the property that genuinely matters is that
 * SIGNING OUT is not permission-gated. It is not: `SessionUserMenu` renders on
 * authentication, so a user whose permissions were fully revoked can still end
 * their session. See `docs/sign-out-verification.md`.
 */
const OPERATIONAL_VIEW_CODES = [
  'catalog.view',
  'organization.view',
  'warehouse.view',
  'inventory.view',
  'document.view',
  'count.view',
  'asset.view',
  'report.view',
] as const satisfies readonly PermissionCode[]

export const ROUTE_METADATA: RouteMetaMap = {
  login: { labelAr: 'تسجيل الدخول', group: 'auth', public: true },

  dashboard: {
    labelAr: 'لوحة المعلومات',
    group: 'dashboard',
    permissionAny: OPERATIONAL_VIEW_CODES,
  },

  // Permission-gated like every other protected route — see the note on
  // OPERATIONAL_VIEW_CODES above. The user menu that links to these is NOT
  // permission-gated, so a revoked session can always sign out.
  profile: {
    labelAr: 'الملف الشخصي',
    group: 'account',
    permissionAny: OPERATIONAL_VIEW_CODES,
    parent: 'dashboard',
  },
  settings: {
    labelAr: 'الإعدادات',
    group: 'account',
    permissionAny: OPERATIONAL_VIEW_CODES,
    parent: 'dashboard',
  },

  catalogDomains: {
    labelAr: 'مجالات التصنيف',
    group: 'catalog',
    permissions: ['catalog.view'],
    parent: 'dashboard',
  },
  catalogCategories: {
    labelAr: 'التصنيفات',
    group: 'catalog',
    permissions: ['catalog.view'],
    parent: 'catalogDomains',
  },
  catalogFamilies: {
    labelAr: 'العائلات',
    group: 'catalog',
    permissions: ['catalog.view'],
    parent: 'catalogCategories',
  },
  catalogMaterials: {
    labelAr: 'الأصناف',
    group: 'catalog',
    permissions: ['catalog.view'],
    parent: 'catalogFamilies',
  },
  catalogMaterialDetail: {
    labelAr: 'تفاصيل المادة',
    group: 'catalog',
    permissions: ['catalog.view'],
    parent: 'catalogMaterials',
  },
  catalogUnits: {
    labelAr: 'وحدات القياس',
    group: 'catalog',
    permissions: ['catalog.view'],
    parent: 'dashboard',
  },

  organizationOrganizations: {
    labelAr: 'المنظمات',
    group: 'organization',
    permissions: ['organization.view'],
    parent: 'dashboard',
  },
  organizationSites: {
    labelAr: 'المواقع',
    group: 'organization',
    permissions: ['organization.view'],
    parent: 'dashboard',
  },
  organizationSiteDetail: {
    labelAr: 'تفاصيل الموقع',
    group: 'organization',
    permissions: ['organization.view'],
    parent: 'organizationSites',
  },
  organizationOrgUnits: {
    labelAr: 'الوحدات التنظيمية',
    group: 'organization',
    permissions: ['organization.view'],
    parent: 'organizationSites',
  },
  organizationEmployees: {
    labelAr: 'الموظفون',
    group: 'organization',
    permissions: ['organization.view'],
    parent: 'organizationOrgUnits',
  },
  organizationEmployeeDetail: {
    labelAr: 'تفاصيل الموظف',
    group: 'organization',
    permissions: ['organization.view'],
    parent: 'organizationEmployees',
  },
  organizationExternalParties: {
    labelAr: 'الجهات الخارجية',
    group: 'organization',
    permissions: ['organization.view'],
    parent: 'dashboard',
  },

  warehouses: {
    labelAr: 'المستودعات',
    group: 'warehouses',
    permissions: ['warehouse.view'],
    parent: 'dashboard',
  },
  warehouseDetail: {
    labelAr: 'تفاصيل المستودع',
    group: 'warehouses',
    permissions: ['warehouse.view'],
    parent: 'warehouses',
  },

  inventoryBalances: {
    labelAr: 'أرصدة المخزون',
    group: 'inventory',
    permissions: ['inventory.view'],
    parent: 'dashboard',
  },
  inventoryBalanceReconciliation: {
    labelAr: 'مطابقة أرصدة المخزون',
    group: 'inventory',
    permissions: ['inventory.balance.verify'],
    parent: 'inventoryBalances',
  },
  inventoryBalanceDetail: {
    labelAr: 'تفاصيل الرصيد',
    group: 'inventory',
    permissions: ['inventory.view'],
    parent: 'inventoryBalances',
  },
  inventoryMovements: {
    labelAr: 'حركات المخزون',
    group: 'inventory',
    permissions: ['inventory.view'],
    parent: 'inventoryBalances',
  },
  inventoryMovementDetail: {
    labelAr: 'تفاصيل حركة المخزون',
    group: 'inventory',
    permissions: ['inventory.view'],
    parent: 'inventoryMovements',
  },

  documentReceiving: {
    labelAr: 'سندات الاستلام',
    group: 'documents',
    permissions: ['document.view'],
    parent: 'dashboard',
  },
  documentReceivingNew: {
    labelAr: 'سند استلام جديد',
    group: 'documents',
    permissions: ['document.view', 'document.create'],
    parent: 'documentReceiving',
  },
  documentReceivingDetail: {
    labelAr: 'تفاصيل سند الاستلام',
    group: 'documents',
    permissions: ['document.view'],
    parent: 'documentReceiving',
  },
  documentIssue: {
    labelAr: 'سندات الصرف',
    group: 'documents',
    permissions: ['document.view'],
    parent: 'dashboard',
  },
  documentIssueNew: {
    labelAr: 'سند صرف جديد',
    group: 'documents',
    permissions: ['document.view', 'document.create'],
    parent: 'documentIssue',
  },
  documentIssueDetail: {
    labelAr: 'تفاصيل سند الصرف',
    group: 'documents',
    permissions: ['document.view'],
    parent: 'documentIssue',
  },
  documentTransfer: {
    labelAr: 'سندات التحويل',
    group: 'documents',
    permissions: ['document.view'],
    parent: 'dashboard',
  },
  documentTransferNew: {
    labelAr: 'سند تحويل جديد',
    group: 'documents',
    permissions: ['document.view', 'document.create'],
    parent: 'documentTransfer',
  },
  documentTransferDetail: {
    labelAr: 'تفاصيل سند التحويل',
    group: 'documents',
    permissions: ['document.view'],
    parent: 'documentTransfer',
  },
  documentOpening: {
    labelAr: 'سندات الافتتاح',
    group: 'documents',
    permissions: ['document.view'],
    parent: 'dashboard',
  },
  documentOpeningNew: {
    labelAr: 'سند فتح افتتاحي جديد',
    group: 'documents',
    permissions: ['document.view', 'document.create'],
    parent: 'documentOpening',
  },
  documentOpeningDetail: {
    labelAr: 'تفاصيل سند الفتح الافتتاحي',
    group: 'documents',
    permissions: ['document.view'],
    parent: 'documentOpening',
  },
  documentReturn: {
    labelAr: 'سندات الإرجاع',
    group: 'documents',
    permissions: ['document.view'],
    parent: 'dashboard',
  },
  documentReturnNew: {
    labelAr: 'سند إرجاع جديد',
    group: 'documents',
    permissions: ['document.view', 'document.create'],
    parent: 'documentReturn',
  },
  documentReturnDetail: {
    labelAr: 'تفاصيل سند الإرجاع',
    group: 'documents',
    permissions: ['document.view'],
    parent: 'documentReturn',
  },

  adjustments: {
    labelAr: 'سندات التسوية',
    group: 'adjustments',
    permissions: ['document.view'],
    parent: 'dashboard',
  },
  adjustmentNew: {
    labelAr: 'سند تسوية جديد',
    group: 'adjustments',
    permissions: ['document.view', 'document.create', 'document.post'],
    parent: 'adjustments',
  },
  assetDisposalNew: {
    labelAr: 'سند إعدام أصل',
    group: 'adjustments',
    permissions: ['document.view', 'document.create', 'document.post'],
    parent: 'adjustments',
  },
  adjustmentDetail: {
    labelAr: 'تفاصيل سند التسوية',
    group: 'adjustments',
    permissions: ['document.view'],
    parent: 'adjustments',
  },

  counts: {
    labelAr: 'جلسات الجرد',
    group: 'counts',
    permissions: ['count.view'],
    parent: 'dashboard',
  },
  countNew: {
    labelAr: 'جلسة جرد جديدة',
    group: 'counts',
    permissions: ['count.view', 'count.plan'],
    parent: 'counts',
  },
  countDetail: {
    labelAr: 'تفاصيل جلسة الجرد',
    group: 'counts',
    permissions: ['count.view'],
    parent: 'counts',
  },

  assets: {
    labelAr: 'سجل الأصول',
    group: 'assets-custody',
    permissions: ['asset.view'],
    parent: 'dashboard',
  },
  assetDetail: {
    labelAr: 'تفاصيل الأصل',
    group: 'assets-custody',
    permissions: ['asset.view'],
    parent: 'assets',
  },
  assetCustodyHistory: {
    labelAr: 'سجل عهدة الأصل',
    group: 'assets-custody',
    permissions: ['asset.view'],
    parent: 'assetDetail',
  },
  custodyPending: {
    labelAr: 'الأصول بانتظار التكليف',
    group: 'assets-custody',
    // The pending list is a READ: the server serves `GET /custodies/pending`
    // with the same `asset.view` permission as every other custody read (see
    // `PermissionCodes.Custodies.View`). `custody.assign` gates the WRITE
    // affordance on the page (the assignment button), not the route.
    permissions: ['asset.view'],
    parent: 'assets',
  },
  custodyActive: {
    labelAr: 'سجل العهد',
    group: 'assets-custody',
    permissions: ['asset.view'],
    parent: 'assets',
  },
  custodyDetail: {
    labelAr: 'تفاصيل العهدة',
    group: 'assets-custody',
    permissions: ['asset.view'],
    parent: 'custodyActive',
  },

  audit: {
    labelAr: 'سجل التدقيق',
    group: 'audit',
    permissions: ['audit.view'],
    parent: 'dashboard',
  },
  reports: {
    labelAr: 'التقارير',
    group: 'reports',
    permissions: ['report.view'],
    parent: 'dashboard',
  },

  adminUsers: {
    labelAr: 'المستخدمون',
    group: 'admin',
    permissions: ['admin.user.view'],
    parent: 'dashboard',
  },
  adminUserDetail: {
    labelAr: 'تفاصيل المستخدم',
    group: 'admin',
    permissions: ['admin.user.view'],
    parent: 'adminUsers',
  },
  adminRoles: {
    labelAr: 'الأدوار',
    group: 'admin',
    permissions: ['admin.role.view'],
    parent: 'dashboard',
  },
  adminRoleDetail: {
    labelAr: 'تفاصيل الدور',
    group: 'admin',
    permissions: ['admin.role.view'],
    parent: 'adminRoles',
  },

  devGallery: { labelAr: 'معرض المكونات', group: 'dev', devOnly: true, public: true },
  notFound: { labelAr: 'الصفحة غير موجودة', group: 'system', public: true },
} as const
