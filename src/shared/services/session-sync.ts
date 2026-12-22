import type { SessionResponse } from '@/shared/auth/session.types'

export type SessionSyncMessage =
  | Readonly<{ type: 'session-updated'; session: SessionResponse; at: number }>
  | Readonly<{ type: 'session-ended'; at: number }>

type UnstampedSessionSyncMessage =
  | Readonly<{ type: 'session-updated'; session: SessionResponse }>
  | Readonly<{ type: 'session-ended' }>

export interface SessionSync {
  publish: (message: UnstampedSessionSyncMessage) => void
  subscribe: (listener: (message: SessionSyncMessage) => void) => () => void
  runExclusive: <T>(task: () => Promise<T>) => Promise<T>
  dispose: () => void
}

interface SessionSyncEnvironment {
  BroadcastChannel?: typeof BroadcastChannel
  localStorage?: Storage
  addEventListener?: typeof window.addEventListener
  removeEventListener?: typeof window.removeEventListener
  locks?: LockManager
  now?: () => number
  senderId?: string
}

const CHANNEL_NAME = 'eiams.auth.session'
const STORAGE_KEY = 'eiams.auth.sync'
const LOCK_NAME = 'eiams.auth.refresh'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).length === keys.length && keys.every((key) => key in value)
}

function isDenseStringArray(value: unknown[]): value is string[] {
  if (Object.keys(value).length !== value.length) return false
  for (let index = 0; index < value.length; index += 1) {
    if (!Object.hasOwn(value, index) || typeof value[index] !== 'string') return false
  }
  return true
}

function isSession(value: unknown): value is SessionResponse {
  if (
    !isRecord(value) ||
    !isRecord(value['user']) ||
    !isRecord(value['role']) ||
    !isRecord(value['activeScope'])
  )
    return false
  const user = value['user']
  const role = value['role']
  const scope = value['activeScope']
  const scopeType = scope['scopeType']
  const scopeId = scope['scopeId']
  return (
    hasExactKeys(value, ['user', 'role', 'activeScope', 'permissionCodes']) &&
    hasExactKeys(user, ['id', 'email', 'firstName', 'lastName', 'employeeId', 'employeeName']) &&
    hasExactKeys(role, ['id', 'name', 'nameAr', 'description']) &&
    hasExactKeys(scope, ['scopeType', 'scopeId', 'scopeName']) &&
    typeof user['id'] === 'string' &&
    typeof user['email'] === 'string' &&
    typeof user['firstName'] === 'string' &&
    typeof user['lastName'] === 'string' &&
    (typeof user['employeeId'] === 'string' || user['employeeId'] === null) &&
    (typeof user['employeeName'] === 'string' || user['employeeName'] === null) &&
    typeof role['id'] === 'string' &&
    typeof role['name'] === 'string' &&
    typeof role['nameAr'] === 'string' &&
    (typeof role['description'] === 'string' || role['description'] === null) &&
    (scopeType === 'Enterprise' || scopeType === 'Site' || scopeType === 'Warehouse') &&
    (scopeType === 'Enterprise'
      ? scopeId === null
      : typeof scopeId === 'string' && scopeId.length > 0) &&
    typeof scope['scopeName'] === 'string' &&
    Array.isArray(value['permissionCodes']) &&
    isDenseStringArray(value['permissionCodes'])
  )
}

function safeSession(value: Record<string, unknown>): SessionResponse {
  const user = value['user'] as Record<string, unknown>
  const role = value['role'] as Record<string, unknown>
  const scope = value['activeScope'] as Record<string, unknown>
  return {
    user: {
      id: user['id'] as string,
      email: user['email'] as string,
      firstName: user['firstName'] as string,
      lastName: user['lastName'] as string,
      employeeId: user['employeeId'] as string | null,
      employeeName: user['employeeName'] as string | null,
    },
    role: {
      id: role['id'] as string,
      name: role['name'] as string,
      nameAr: role['nameAr'] as string,
      description: role['description'] as string | null,
    },
    activeScope: {
      scopeType: scope['scopeType'] as SessionResponse['activeScope']['scopeType'],
      scopeId: scope['scopeId'] as string | null,
      scopeName: scope['scopeName'] as string,
    },
    permissionCodes: (value['permissionCodes'] as string[]).slice(),
  }
}

function parseMessage(value: unknown): SessionSyncMessage | null {
  if (!isRecord(value) || !Number.isFinite(value['at'])) return null
  if (value['type'] === 'session-ended' && hasExactKeys(value, ['type', 'at']))
    return { type: value['type'], at: value['at'] as number }
  if (
    value['type'] === 'session-updated' &&
    hasExactKeys(value, ['type', 'session', 'at']) &&
    isSession(value['session'])
  ) {
    return {
      type: value['type'],
      session: safeSession(value['session'] as unknown as Record<string, unknown>),
      at: value['at'] as number,
    }
  }
  return null
}

export function createSessionSync(
  environment: SessionSyncEnvironment = globalThis as SessionSyncEnvironment,
): SessionSync {
  const listeners = new Set<(message: SessionSyncMessage) => void>()
  const senderId = environment.senderId ?? createSenderId()
  const channel = environment.BroadcastChannel
    ? new environment.BroadcastChannel(CHANNEL_NAME)
    : null
  const locks =
    environment.locks ?? (typeof navigator === 'undefined' ? undefined : navigator.locks)
  let disposed = false

  const deliver = (value: unknown) => {
    const message = parseMessage(value)
    if (!disposed && message) for (const listener of [...listeners]) listener(message)
  }
  if (channel)
    channel.onmessage = (event: MessageEvent<unknown>) => {
      const envelope: unknown = event.data
      if (
        !isRecord(envelope) ||
        !hasExactKeys(envelope, ['senderId', 'message']) ||
        typeof envelope['senderId'] !== 'string' ||
        envelope['senderId'] === senderId
      )
        return
      deliver(envelope['message'])
    }

  const storageListener = (event: StorageEvent) => {
    if (event.key !== STORAGE_KEY || !event.newValue) return
    try {
      const envelope: unknown = JSON.parse(event.newValue)
      if (
        !isRecord(envelope) ||
        !hasExactKeys(envelope, ['nonce', 'senderId', 'message']) ||
        typeof envelope['senderId'] !== 'string' ||
        typeof envelope['nonce'] !== 'string' ||
        envelope['nonce'].length === 0 ||
        envelope['senderId'] === senderId
      )
        return
      deliver(envelope['message'])
    } catch {
      // Storage events are untrusted input.
    }
  }
  environment.addEventListener?.('storage', storageListener as EventListener)

  return {
    publish(message) {
      if (disposed) return
      const clockValue = (environment.now ?? Date.now)()
      const safeMessage =
        message.type === 'session-updated'
          ? {
              type: message.type,
              session: safeSession(message.session as unknown as Record<string, unknown>),
            }
          : message
      const stamped = {
        ...safeMessage,
        at: Number.isFinite(clockValue) ? clockValue : Date.now(),
      } as SessionSyncMessage
      channel?.postMessage({ senderId, message: stamped })
      if (!channel && environment.localStorage) {
        try {
          environment.localStorage.setItem(
            STORAGE_KEY,
            JSON.stringify({
              nonce: `${stamped.at}-${Math.random()}`,
              senderId,
              message: stamped,
            }),
          )
          environment.localStorage.removeItem(STORAGE_KEY)
        } catch {
          // Cross-tab synchronization is opportunistic.
        }
      }
    },
    subscribe(listener) {
      if (disposed) return () => undefined
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    async runExclusive(task) {
      if (!locks) return task()
      const controller = new AbortController()
      const timeout = globalThis.setTimeout(() => controller.abort(), 30_000)
      try {
        return await locks.request(
          LOCK_NAME,
          { mode: 'exclusive', signal: controller.signal },
          task,
        )
      } finally {
        globalThis.clearTimeout(timeout)
      }
    },
    dispose() {
      if (disposed) return
      disposed = true
      channel?.close()
      environment.removeEventListener?.('storage', storageListener as EventListener)
      listeners.clear()
    },
  }
}

function createSenderId(): string {
  try {
    return globalThis.crypto.randomUUID()
  } catch {
    return `${Date.now()}-${Math.random()}-${Math.random()}`
  }
}
