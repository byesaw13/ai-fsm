import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('../../db', () => ({ query: vi.fn() }))

import { INTERNAL_SECRET_HEADER, internalApiSecret, resolveInternalSession, resolveServiceSession } from '../service-token'
import { query } from '../../db'

const mockQuery = vi.mocked(query)
const TOKEN = 'secret-token-0123456789-0123456789-abcd'
const OWNER = { id: 'u-1', account_id: 'a-1', role: 'owner' }

function req(headers: Record<string, string> = { authorization: `Bearer ${TOKEN}` }) {
  return new Request('http://localhost/api/v1/test', { headers })
}

beforeEach(() => {
  vi.clearAllMocks()
  process.env.DOVETAILS_OS_SERVICE_TOKEN = TOKEN
  process.env.DOVETAILS_MCP_USER_EMAIL = 'owner@example.com'
  mockQuery.mockResolvedValue([OWNER])
})
afterEach(() => {
  delete process.env.DOVETAILS_OS_SERVICE_TOKEN
  delete process.env.DOVETAILS_MCP_USER_EMAIL
})

describe('resolveServiceSession', () => {
  it('returns the owner session for the correct token', async () => {
    const s = await resolveServiceSession(req(), 'trace-1')
    expect(s).toEqual({ userId: 'u-1', accountId: 'a-1', role: 'owner', traceId: 'trace-1', client: 'dovetails-os' })
  })

  it('returns null for a wrong token (including different length)', async () => {
    expect(await resolveServiceSession(req({ authorization: 'Bearer nope' }), 't')).toBeNull()
    expect(await resolveServiceSession(req({ authorization: 'Bearer secret-token-0123456789-0123456789-abcX' }), 't')).toBeNull()
    expect(mockQuery).not.toHaveBeenCalled()
  })

  it('returns null when the header is missing or not Bearer', async () => {
    expect(await resolveServiceSession(req({}), 't')).toBeNull()
    expect(await resolveServiceSession(req({ authorization: 'Basic secret-token' }), 't')).toBeNull()
  })

  it('returns null when the env var is empty, even for an empty bearer', async () => {
    process.env.DOVETAILS_OS_SERVICE_TOKEN = ''
    expect(await resolveServiceSession(req(), 't')).toBeNull()
    expect(await resolveServiceSession(req({ authorization: 'Bearer ' }), 't')).toBeNull()
    delete process.env.DOVETAILS_OS_SERVICE_TOKEN
    expect(await resolveServiceSession(req(), 't')).toBeNull()
  })

  it('throws when the owner user has role tech', async () => {
    mockQuery.mockResolvedValue([{ ...OWNER, role: 'tech' }])
    await expect(resolveServiceSession(req(), 't')).rejects.toThrow('MCP owner must be owner/admin')
  })

  it('sets client from a valid x-mcp-client and keeps the uuid traceId', async () => {
    const s = await resolveServiceSession(
      req({ authorization: `Bearer ${TOKEN}`, 'x-mcp-client': 'dovetails-os' }),
      'trace-9',
    )
    expect(s?.client).toBe('dovetails-os')
    expect(s?.traceId).toBe('trace-9')
  })

  it('refuses any client name other than dovetails-os (the service token is DovetailsOS only)', async () => {
    for (const other of ['claude', 'claude-code', 'chatgpt', 'dovetails-os-2']) {
      expect(
        await resolveServiceSession(req({ authorization: `Bearer ${TOKEN}`, 'x-mcp-client': other }), 't'),
      ).toBeNull()
    }
    expect(mockQuery).not.toHaveBeenCalled()
  })

  it('rejects a malformed x-mcp-client', async () => {
    for (const bad of ['Evil Client', 'a'.repeat(33), 'x:y', '']) {
      expect(
        await resolveServiceSession(req({ authorization: `Bearer ${TOKEN}`, 'x-mcp-client': bad }), 't'),
      ).toBeNull()
    }
  })

  it('treats a token shorter than 32 chars as disabled', async () => {
    process.env.DOVETAILS_OS_SERVICE_TOKEN = 'short'
    expect(await resolveServiceSession(req({ authorization: 'Bearer short' }), 't')).toBeNull()
  })

  it('throws for an unknown or ambiguous owner email', async () => {
    mockQuery.mockResolvedValue([])
    await expect(resolveServiceSession(req(), 't')).rejects.toThrow()
    mockQuery.mockResolvedValue([OWNER, { ...OWNER, id: 'u-2' }])
    await expect(resolveServiceSession(req(), 't')).rejects.toThrow('ambiguous')
  })
})

describe('resolveInternalSession (MCP write tools over loopback)', () => {
  const ok = () => ({ [INTERNAL_SECRET_HEADER]: internalApiSecret(), 'x-mcp-client': 'claude' })

  it('is one random 64-hex secret per process, shared through globalThis', () => {
    expect(internalApiSecret()).toMatch(/^[0-9a-f]{64}$/)
    expect(internalApiSecret()).toBe(internalApiSecret())
    expect((globalThis as Record<symbol, unknown>)[Symbol.for('ai-fsm.internal-api-secret')]).toBe(internalApiSecret())
  })

  it('resolves the owner with the caller client for the secret on a loopback request', async () => {
    const s = await resolveInternalSession(req(ok()), 't-1')
    expect(s).toEqual({ userId: 'u-1', accountId: 'a-1', role: 'owner', traceId: 't-1', client: 'claude' })
    const viaNext = await resolveInternalSession(req({ ...ok(), 'x-forwarded-for': '::ffff:127.0.0.1' }), 't')
    expect(viaNext?.client).toBe('claude')
  })

  it('refuses the DovetailsOS service token, a wrong secret, or no secret', async () => {
    expect(await resolveInternalSession(req({ authorization: `Bearer ${TOKEN}` }), 't')).toBeNull()
    expect(await resolveInternalSession(req({ [INTERNAL_SECRET_HEADER]: TOKEN, 'x-mcp-client': 'x' }), 't')).toBeNull()
    expect(await resolveInternalSession(req({ [INTERNAL_SECRET_HEADER]: '', 'x-mcp-client': 'x' }), 't')).toBeNull()
    expect(mockQuery).not.toHaveBeenCalled()
  })

  it('refuses the secret on a request that came through the tunnel', async () => {
    expect(await resolveInternalSession(req({ ...ok(), 'cf-connecting-ip': '203.0.113.9' }), 't')).toBeNull()
    expect(await resolveInternalSession(req({ ...ok(), 'x-forwarded-for': '203.0.113.9' }), 't')).toBeNull()
    expect(await resolveInternalSession(req({ ...ok(), 'x-forwarded-for': '127.0.0.1, 203.0.113.9' }), 't')).toBeNull()
  })

  it('requires a valid client name', async () => {
    expect(await resolveInternalSession(req({ [INTERNAL_SECRET_HEADER]: internalApiSecret() }), 't')).toBeNull()
    expect(await resolveInternalSession(req({ ...ok(), 'x-mcp-client': 'Bad Name' }), 't')).toBeNull()
  })
})
