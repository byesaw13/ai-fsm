import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('../../db', () => ({ queryOne: vi.fn() }))

import { resolveServiceSession } from '../service-token'
import { queryOne } from '../../db'

const mockQueryOne = vi.mocked(queryOne)
const OWNER = { id: 'u-1', account_id: 'a-1', role: 'owner' }

function req(headers: Record<string, string> = { authorization: 'Bearer secret-token' }) {
  return new Request('http://localhost/api/v1/test', { headers })
}

beforeEach(() => {
  vi.clearAllMocks()
  process.env.DOVETAILS_OS_SERVICE_TOKEN = 'secret-token'
  process.env.DOVETAILS_MCP_USER_EMAIL = 'owner@example.com'
  mockQueryOne.mockResolvedValue(OWNER)
})
afterEach(() => {
  delete process.env.DOVETAILS_OS_SERVICE_TOKEN
  delete process.env.DOVETAILS_MCP_USER_EMAIL
})

describe('resolveServiceSession', () => {
  it('returns the owner session for the correct token', async () => {
    const s = await resolveServiceSession(req(), 'trace-1')
    expect(s).toEqual({ userId: 'u-1', accountId: 'a-1', role: 'owner', traceId: 'trace-1' })
  })

  it('returns null for a wrong token (including different length)', async () => {
    expect(await resolveServiceSession(req({ authorization: 'Bearer nope' }), 't')).toBeNull()
    expect(await resolveServiceSession(req({ authorization: 'Bearer secret-tokeX' }), 't')).toBeNull()
    expect(mockQueryOne).not.toHaveBeenCalled()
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
    mockQueryOne.mockResolvedValue({ ...OWNER, role: 'tech' })
    await expect(resolveServiceSession(req(), 't')).rejects.toThrow('MCP owner must be owner/admin')
  })

  it('builds an mcp traceId from x-mcp-client', async () => {
    const s = await resolveServiceSession(
      req({ authorization: 'Bearer secret-token', 'x-mcp-client': 'dovetails-os' }),
      't',
    )
    expect(s?.traceId).toMatch(/^mcp:dovetails-os:[0-9a-f-]{36}$/)
  })
})
