import { describe, expect, it, vi } from 'vitest'

import { createSessionSync } from '@/shared/services/session-sync'
import { createSessionRole, createSessionScope, createSessionUser } from '@/test/msw/factories'

class FakeChannel {
  static instances: FakeChannel[] = []
  onmessage: ((event: MessageEvent<unknown>) => void) | null = null
  closed = false
  readonly name: string
  constructor(name: string) {
    this.name = name
    FakeChannel.instances.push(this)
  }
  postMessage(data: unknown) {
    for (const channel of FakeChannel.instances) {
      if (channel !== this && channel.name === this.name && !channel.closed) {
        channel.onmessage?.({ data } as MessageEvent<unknown>)
      }
    }
  }
  close() {
    this.closed = true
  }
}

const session = {
  user: createSessionUser(),
  role: createSessionRole(),
  activeScope: createSessionScope(),
  permissionCodes: ['document.read'],
}

describe('session sync', () => {
  it('round-trips validated messages without self-delivery and closes channels', () => {
    FakeChannel.instances = []
    const left = createSessionSync({
      BroadcastChannel: FakeChannel as unknown as typeof BroadcastChannel,
      now: () => 10,
    })
    const right = createSessionSync({
      BroadcastChannel: FakeChannel as unknown as typeof BroadcastChannel,
      now: () => 10,
    })
    const leftListener = vi.fn()
    const rightListener = vi.fn()
    left.subscribe(leftListener)
    right.subscribe(rightListener)
    left.publish({ type: 'session-updated', session })
    expect(leftListener).not.toHaveBeenCalled()
    expect(rightListener).toHaveBeenCalledWith({ type: 'session-updated', session, at: 10 })
    ;(FakeChannel.instances[0] as FakeChannel).onmessage?.({
      data: { type: 'bad', at: 3 },
    } as MessageEvent)
    expect(leftListener).not.toHaveBeenCalled()
    const sparsePermissions = new Array<string>(1)
    ;(FakeChannel.instances[1] as FakeChannel).onmessage?.({
      data: {
        senderId: 'peer',
        message: {
          type: 'session-updated',
          at: 11,
          session: { ...session, permissionCodes: sparsePermissions },
        },
      },
    } as MessageEvent)
    expect(rightListener).toHaveBeenCalledTimes(1)
    right.dispose()
    expect(FakeChannel.instances[1]?.closed).toBe(true)
    left.dispose()
  })

  it('delivers fallback messages between peers, rejects malformed projections, and cleans up writes', () => {
    const writes: string[] = []
    const storageListeners = new Map<string, EventListener>()
    const storage = {
      setItem: vi.fn((key: string, value: string) => writes.push(key + value)),
      removeItem: vi.fn((key: string) => writes.push(key)),
      getItem: vi.fn(),
      clear: vi.fn(),
      key: vi.fn(),
      length: 0,
    } as Storage
    const makePeer = (senderId: string) =>
      createSessionSync({
        localStorage: storage,
        senderId,
        now: () => 12,
        addEventListener: ((type: string, listener: EventListener) =>
          storageListeners.set(`${senderId}:${type}`, listener)) as typeof window.addEventListener,
        removeEventListener: ((type: string) =>
          storageListeners.delete(`${senderId}:${type}`)) as typeof window.removeEventListener,
      })
    const sender = makePeer('tab-a')
    const receiver = makePeer('tab-b')
    const received = vi.fn()
    receiver.subscribe(received)
    sender.publish({ type: 'session-updated', session })
    expect(storage.setItem).toHaveBeenCalledOnce()
    expect(storage.removeItem).toHaveBeenCalledWith('eiams.auth.sync')
    const peerEnvelope = writes[0]?.slice('eiams.auth.sync'.length)
    expect(peerEnvelope).toBeDefined()
    storageListeners.get('tab-b:storage')?.({
      key: 'eiams.auth.sync',
      newValue: peerEnvelope ?? null,
    } as StorageEvent)
    expect(received).toHaveBeenCalledWith({ type: 'session-updated', session, at: 12 })
    storageListeners.get('tab-b:storage')?.({
      key: 'eiams.auth.sync',
      newValue: JSON.stringify({
        nonce: 'self',
        senderId: 'tab-b',
        message: { type: 'session-ended', at: 12 },
      }),
    } as StorageEvent)
    expect(received).toHaveBeenCalledTimes(1)
    const sendEnvelope = (message: unknown) =>
      storageListeners.get('tab-b:storage')?.({
        key: 'eiams.auth.sync',
        newValue: JSON.stringify({ nonce: 'n', senderId: 'tab-a', message }),
      } as StorageEvent)
    sendEnvelope({
      type: 'session-updated',
      at: 13,
      session: {
        ...session,
        activeScope: { ...session.activeScope, scopeType: 'Unknown' },
      },
    })
    sendEnvelope({
      type: 'session-updated',
      at: 14,
      session: {
        ...session,
        user: { id: session.user.id, email: 'missing-fields@example.test' },
      },
    })
    sendEnvelope({ type: 'session-ended', at: 15, extra: 'not-allowed' })
    expect(received).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(writes)).not.toContain('token')
    sender.dispose()
    receiver.dispose()
    expect(() => createSessionSync({}).publish({ type: 'session-ended' })).not.toThrow()
  })

  it('aborts lock acquisition after thirty seconds and skips locks when unavailable', async () => {
    vi.useFakeTimers()
    try {
      const locks = {
        request: vi.fn(
          (_name: string, options: { signal: AbortSignal }) =>
            new Promise((_resolve, reject) => {
              options.signal.addEventListener('abort', () => reject(new Error('aborted')))
            }),
        ),
      } as unknown as LockManager
      const sync = createSessionSync({ locks })
      const rejection = expect(sync.runExclusive(async () => 'done')).rejects.toThrow('aborted')
      await vi.advanceTimersByTimeAsync(30_000)
      await rejection
      sync.dispose()

      const noLocks = createSessionSync({})
      await expect(noLocks.runExclusive(async () => 'direct')).resolves.toBe('direct')
      noLocks.dispose()
    } finally {
      vi.useRealTimers()
    }
  })
})
