import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

// The real service-token module; only the cookie session and the DB are faked.
vi.mock('next/headers', () => ({ cookies: vi.fn(() => ({ get: vi.fn() })) }))
vi.mock('../session', () => ({ getSession: vi.fn().mockResolvedValue(null) }))
vi.mock('../../db', () => ({ query: vi.fn().mockResolvedValue([{ id: 'u-1', account_id: 'a-1', role: 'owner' }]) }))

import { requireAuth, withRole } from '../middleware'
import { INTERNAL_SECRET_HEADER, internalApiSecret } from '../service-token'

const TOKEN = 'secret-token-0123456789-0123456789-abcd'
const v1 = (headers: Record<string, string>) => new NextRequest('http://localhost/api/v1/estimates', { headers })

beforeEach(() => {
  process.env.DOVETAILS_OS_SERVICE_TOKEN = TOKEN
  process.env.DOVETAILS_MCP_USER_EMAIL = 'owner@example.com'
})
afterEach(() => {
  delete process.env.DOVETAILS_OS_SERVICE_TOKEN
  delete process.env.DOVETAILS_MCP_USER_EMAIL
})

describe('/api/v1 auth and the DovetailsOS service token', () => {
  it('a raw service token is 401 on an /api/v1 route, with or without x-mcp-client', async () => {
    const handler = vi.fn()
    for (const headers of [
      { authorization: `Bearer ${TOKEN}` },
      { authorization: `Bearer ${TOKEN}`, 'x-mcp-client': 'dovetails-os' },
    ]) {
      const res = await withRole(['owner', 'admin'], handler)(v1(headers))
      expect(res.status).toBe(401)
    }
    expect(handler).not.toHaveBeenCalled()
  })

  it('the service token sent as the loopback secret header is 401 too', async () => {
    const r = await requireAuth(v1({ [INTERNAL_SECRET_HEADER]: TOKEN, 'x-mcp-client': 'dovetails-os' }))
    expect(r.success).toBe(false)
  })

  it('the per-process loopback secret is the owner session with the caller client', async () => {
    const r = await requireAuth(v1({ [INTERNAL_SECRET_HEADER]: internalApiSecret(), 'x-mcp-client': 'claude' }))
    expect(r.success).toBe(true)
    if (r.success) expect(r.session).toMatchObject({ userId: 'u-1', role: 'owner', client: 'claude' })
  })
})
