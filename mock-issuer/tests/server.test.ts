import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Secp256k1Keypair } from '@atproto/crypto'
import {
  assertSubjectBinding,
  verifyEntitlementCredential,
  verifyVoucher,
  type ProductRecord,
  type VerifierDeps,
} from '@atproto-payments/attest-core'
import { createIdentity, createMockIssuer, type MockIssuer } from '../src/index.js'

const ANNA = 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa'
const BEN = 'did:plc:bbbbbbbbbbbbbbbbbbbbbbbb'
const FEEDGEN = 'did:web:feed.example.com'
const SPACE = `at:space/${BEN}/network.eurosky.payments.subscribers/self`

let issuer: MockIssuer
let base: string
let annaToken: string
let feedgenKey: Secp256k1Keypair
let authorityKey: Secp256k1Keypair

const b64url = (obj: unknown) => Buffer.from(JSON.stringify(obj)).toString('base64url')

/** Mint an atproto-style inter-service JWT signed by `key`. */
const serviceJwt = async (key: Secp256k1Keypair, iss: string, aud: string, lxm: string) => {
  const h = b64url({ typ: 'JWT', alg: key.jwtAlg })
  const p = b64url({ iss, aud, lxm, exp: Math.floor(Date.now() / 1000) + 60, jti: 'test-nonce' })
  const sig = await key.sign(new TextEncoder().encode(`${h}.${p}`))
  return `${h}.${p}.${Buffer.from(sig).toString('base64url')}`
}

const get = async (path: string, token?: string) => {
  const res = await fetch(`${base}${path}`, {
    headers: token ? { authorization: `Bearer ${token}` } : {},
  })
  return { status: res.status, body: (await res.json()) as any }
}

const post = async (path: string, body: unknown, token?: string) => {
  const res = await fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  })
  return { status: res.status, body: (await res.json()) as any }
}

const verifierDeps = (): VerifierDeps => ({
  resolveVerificationMethod: async () => issuer.identity.didKey,
  getOffer: async () => ({
    tiers: [{ id: 'gold', name: 'Gold' }],
    authorizedIssuers: [issuer.identity.did],
    createdAt: '2026-08-01T00:00:00.000Z',
  }),
  getProduct: async () => null,
})

beforeAll(async () => {
  issuer = createMockIssuer(await createIdentity())
  await new Promise<void>((resolve) => issuer.server.listen(0, '127.0.0.1', resolve))
  const addr = issuer.server.address()
  if (addr === null || typeof addr === 'string') throw new Error('no port')
  base = `http://127.0.0.1:${addr.port}`

  annaToken = issuer.createSession(ANNA)
  feedgenKey = await Secp256k1Keypair.create()
  authorityKey = await Secp256k1Keypair.create()
  issuer.registerService(FEEDGEN, feedgenKey.did())
  issuer.registerService(BEN, authorityKey.did()) // Ben's DID is also his space's authority
  issuer.registerOffer(BEN, { authorizedServices: [FEEDGEN], authorizedIssuers: [issuer.identity.did] })
})

afterAll(() => {
  issuer.server.close()
})

describe('settle → getCredentials → verify with attest-core', () => {
  it('returns a card that verifies end to end and binds to Anna', async () => {
    await post('/admin/entitlements', { subject: ANNA, creator: BEN, tier: 'gold' })
    const { status, body } = await get(
      `/xrpc/network.eurosky.payments.getCredentials?creator=${BEN}`,
      annaToken,
    )
    expect(status).toBe(200)
    expect(body.credentials).toHaveLength(1)
    expect(body.credentials[0].creator).toBe(BEN)

    const claims = await verifyEntitlementCredential(body.credentials[0].token, verifierDeps())
    expect(claims.iss).toBe(issuer.identity.did)
    expect(() => assertSubjectBinding(claims, ANNA)).not.toThrow()
    expect(() => assertSubjectBinding(claims, BEN)).toThrow()
  })

  it('requires a supporter session', async () => {
    const { status } = await get('/xrpc/network.eurosky.payments.getCredentials')
    expect(status).toBe(401)
  })

  // SPEC §5.0: the proof an issuer must accept is the one the supporter's own
  // PDS mints, so an app can ask on their behalf without ever registering here.
  it('accepts a token the supporter\'s own PDS signed', async () => {
    const annaKey = await Secp256k1Keypair.create()
    issuer.registerService(ANNA, annaKey.did())
    const jwt = await serviceJwt(
      annaKey, ANNA, issuer.identity.did, 'network.eurosky.payments.getCredentials',
    )

    const { status, body } = await get('/xrpc/network.eurosky.payments.getCredentials', jwt)
    expect(status).toBe(200)
    expect(body.credentials).toHaveLength(1)
    const claims = await verifyEntitlementCredential(body.credentials[0].token, verifierDeps())
    expect(() => assertSubjectBinding(claims, ANNA)).not.toThrow()
  })
})

describe('checkEntitlement standing rules', () => {
  const path = `/xrpc/network.eurosky.payments.checkEntitlement?subject=${ANNA}&creator=${BEN}`

  it('answers the subject themselves', async () => {
    const { status, body } = await get(path, annaToken)
    expect(status).toBe(200)
    expect(body).toMatchObject({ active: true, tier: 'gold' })
  })

  it('answers the subject proving themselves with their own PDS', async () => {
    const annaKey = await Secp256k1Keypair.create()
    issuer.registerService(ANNA, annaKey.did())
    const jwt = await serviceJwt(
      annaKey, ANNA, issuer.identity.did, 'network.eurosky.payments.checkEntitlement',
    )
    const { status, body } = await get(path, jwt)
    expect(status).toBe(200)
    expect(body).toMatchObject({ active: true, tier: 'gold' })
  })

  it('answers a creator-authorized service via service auth', async () => {
    const jwt = await serviceJwt(
      feedgenKey, FEEDGEN, issuer.identity.did, 'network.eurosky.payments.checkEntitlement',
    )
    const { status, body } = await get(path, jwt)
    expect(status).toBe(200)
    expect(body.active).toBe(true)
  })

  it('is uniform NoStanding for everyone else', async () => {
    // Unauthenticated-but-well-formed bearer, another user's session, an
    // unauthorized service, and a wrong-lxm token all get the same answer.
    const otherSession = issuer.createSession('did:plc:cccccccccccccccccccccccc')
    const strangerKey = await Secp256k1Keypair.create()
    issuer.registerService('did:web:stranger.example', strangerKey.did())
    const strangerJwt = await serviceJwt(
      strangerKey, 'did:web:stranger.example', issuer.identity.did, 'network.eurosky.payments.checkEntitlement',
    )
    const wrongLxm = await serviceJwt(feedgenKey, FEEDGEN, issuer.identity.did, 'com.example.other')

    for (const token of [otherSession, strangerJwt, wrongLxm, 'garbage']) {
      const { status, body } = await get(path, token)
      expect(status).toBe(400)
      expect(body.error).toBe('NoStanding')
    }
  })

  it('reports inactive for a non-existent entitlement to a caller WITH standing', async () => {
    const { body } = await get(
      `/xrpc/network.eurosky.payments.checkEntitlement?subject=${ANNA}&creator=did:plc:dddddddddddddddddddddddd`,
      annaToken,
    )
    expect(body).toEqual({ active: false })
  })
})

describe('lapse and chargeback', () => {
  it('lapse: cards stop renewing and checks flip to inactive', async () => {
    await post('/admin/lapse', { subject: ANNA, creator: BEN })
    const creds = await get(`/xrpc/network.eurosky.payments.getCredentials`, annaToken)
    expect(creds.body.credentials).toHaveLength(0)
    const check = await get(
      `/xrpc/network.eurosky.payments.checkEntitlement?subject=${ANNA}&creator=${BEN}`,
      annaToken,
    )
    expect(check.body).toEqual({ active: false })
  })

  it('re-settle then chargeback behaves the same', async () => {
    await post('/admin/entitlements', { subject: ANNA, creator: BEN, tier: 'gold' })
    await post('/admin/chargeback', { subject: ANNA, creator: BEN })
    const creds = await get(`/xrpc/network.eurosky.payments.getCredentials`, annaToken)
    expect(creds.body.credentials).toHaveLength(0)
  })
})

describe('checkAccess — the Spaces managing-app socket', () => {
  const LXM = 'com.atproto.managedspace.checkAccess'
  const path = (space: string, repo: string | null = ANNA) =>
    `/xrpc/${LXM}?space=${encodeURIComponent(space)}` + (repo ? `&repo=${repo}` : '')

  it('grants and revokes space access on payment state', async () => {
    await post('/admin/spaces', { space: SPACE, creator: BEN })
    await post('/admin/entitlements', { subject: ANNA, creator: BEN, tier: 'gold' })
    const jwt = await serviceJwt(authorityKey, BEN, issuer.identity.did, LXM)

    const yes = await get(path(SPACE), jwt)
    expect(yes.body).toEqual({ read: true, write: false })

    await post('/admin/lapse', { subject: ANNA, creator: BEN })
    const no = await get(path(SPACE), jwt)
    expect(no.body).toEqual({ read: false, write: false })
  })

  it('answers only the space authority', async () => {
    const jwt = await serviceJwt(feedgenKey, FEEDGEN, issuer.identity.did, LXM)
    const { status } = await get(path(SPACE), jwt)
    expect(status).toBe(401)
  })

  // The token is bound to the method it was minted for; the method was
  // checkUserAccess until the alpha's 2026-11-12 release.
  it("refuses a token minted for the method's old name", async () => {
    const jwt = await serviceJwt(authorityKey, BEN, issuer.identity.did, 'com.atproto.managedspace.checkUserAccess')
    const { status } = await get(path(SPACE), jwt)
    expect(status).toBe(401)
  })

  // One check answers both doors since 2026-11-12. An issuer that answers
  // `write` from the ledger hands every paying supporter a writer's seat in
  // the creator's space.
  it('admits a paying supporter to read and still refuses the write', async () => {
    await post('/admin/spaces', { space: SPACE, creator: BEN })
    await post('/admin/entitlements', { subject: ANNA, creator: BEN, tier: 'gold' })
    const jwt = await serviceJwt(authorityKey, BEN, issuer.identity.did, LXM)

    const { body } = await get(path(SPACE), jwt)
    expect(body).toEqual({ read: true, write: false })
  })

  // A credential asked for without a delegation token reaches us naming
  // nobody. `read: true` there would make a paid space public.
  it('keeps a check that names nobody out', async () => {
    await post('/admin/spaces', { space: SPACE, creator: BEN })
    const jwt = await serviceJwt(authorityKey, BEN, issuer.identity.did, LXM)
    const { status, body } = await get(path(SPACE, null), jwt)
    expect(status).toBe(200)
    expect(body).toEqual({ read: false, write: false })
  })

  it('denies unknown spaces without leaking why', async () => {
    const unknownSpace = `at:space/${BEN}/network.eurosky.payments.subscribers/other`
    const jwt = await serviceJwt(authorityKey, BEN, issuer.identity.did, LXM)
    const { body } = await get(path(unknownSpace), jwt)
    expect(body).toEqual({ read: false, write: false })
  })

  // What hosts sent before the spaces alpha's 2026-11-24 release. No current
  // host sends it, and none would accept a credential minted for it.
  it('refuses a space named the earlier way', async () => {
    await post('/admin/spaces', { space: SPACE, creator: BEN })
    const jwt = await serviceJwt(authorityKey, BEN, issuer.identity.did, LXM)
    const { status } = await get(path(`at://${BEN}/space/network.eurosky.payments.subscribers/self`), jwt)
    expect(status).toBe(400)
  })
})

describe('admin voucher', () => {
  it('mints a voucher that verifies against the badge context', async () => {
    const { body } = await post('/admin/voucher', { subject: ANNA, creator: BEN, tierName: 'Gold' })
    const claims = await verifyVoucher(body.token, { supporter: ANNA, creator: BEN }, verifierDeps())
    expect(claims.tn).toBe('Gold')
  })
})

describe('products (SPEC §2.4): sold once, owned for good', () => {
  const ERIN = 'did:plc:eeeeeeeeeeeeeeeeeeeeeeee'
  const FRANK = 'did:plc:ffffffffffffffffffffffff'
  const CAROL = 'did:plc:cccccccccccccccccccccccc'
  const TOUR_SPACE = `at:space/${BEN}/com.example.tour/3kf2a7xqzlk2c`
  const TOUR = 'com.example.tour:3kf2a7xqzlk2c'
  const CAROL_SPACE = `at:space/${CAROL}/com.example.tour/3kf2a7xqzlk2c`
  const LXM = 'com.atproto.managedspace.checkAccess'
  const CREDS = '/xrpc/network.eurosky.payments.getCredentials'
  let erinToken: string
  let carolKey: Secp256k1Keypair

  const tour = (over: Partial<ProductRecord> = {}): ProductRecord => ({
    name: 'Hidden courtyards of the old town',
    issuer: issuer.identity.did,
    spaces: [TOUR_SPACE],
    prices: [{ value: 500, currency: 'EUR', period: 'once' }],
    createdAt: '2026-12-04T00:00:00.000Z',
    ...over,
  })
  /** A ticket: no space, so it takes a TID key. */
  const ticket = (): ProductRecord => tour({ spaces: undefined, kind: 'ticket' })
  const buy = (product: string, record: ProductRecord, subject = ERIN, creator = BEN) =>
    post('/admin/purchases', { subject, creator, product, record, cid: 'bafyreiexampleversion' })
  const depsFor = (record: ProductRecord | null): VerifierDeps => ({
    ...verifierDeps(),
    getProduct: async () => record,
  })
  const check = (subject: string, product: string, token: string) =>
    get(
      `/xrpc/network.eurosky.payments.checkEntitlement?subject=${subject}&creator=${BEN}&product=${encodeURIComponent(product)}`,
      token,
    )
  const access = async (space: string, repo: string, key = authorityKey, authority = BEN) =>
    get(
      `/xrpc/${LXM}?space=${encodeURIComponent(space)}&repo=${repo}`,
      await serviceJwt(key, authority, issuer.identity.did, LXM),
    )

  beforeAll(async () => {
    erinToken = issuer.createSession(ERIN)
    carolKey = await Secp256k1Keypair.create()
    issuer.registerService(CAROL, carolKey.did())
  })

  it('sells a product and hands the buyer a card that verifies with attest-core', async () => {
    const bought = await buy(TOUR, tour())
    expect(bought.status).toBe(200)
    expect(bought.body.purchase).toMatchObject({ product: TOUR, spaces: [TOUR_SPACE], cid: 'bafyreiexampleversion' })

    const { status, body } = await get(CREDS, erinToken)
    expect(status).toBe(200)
    expect(body.credentials).toEqual([])
    expect(body.productCredentials).toHaveLength(1)
    expect(body.productCredentials[0]).toMatchObject({ creator: BEN, product: TOUR })
    expect(body.cursor).toBeUndefined()

    const claims = await verifyEntitlementCredential(body.productCredentials[0].token, depsFor(tour()))
    expect(claims.ctx).toEqual({ creator: BEN, product: TOUR })
    expect(claims.exp - claims.iat).toBe(7 * 24 * 3600)
    expect(body.productCredentials[0].expiresAt).toBe(new Date(claims.exp * 1000).toISOString())
    expect(() => assertSubjectBinding(claims, ERIN)).not.toThrow()
  })

  it('answers checkEntitlement about a product: owned, with no tier and no expiry', async () => {
    expect((await check(ERIN, TOUR, erinToken)).body).toEqual({ active: true })
    expect((await check(ERIN, 'com.example.tour:other', erinToken)).body).toEqual({ active: false })

    const feedgen = await serviceJwt(feedgenKey, FEEDGEN, issuer.identity.did, 'network.eurosky.payments.checkEntitlement')
    expect((await check(ERIN, TOUR, feedgen)).body).toEqual({ active: true })

    const stranger = await check(ERIN, TOUR, issuer.createSession('did:plc:gggggggggggggggggggggggg'))
    expect(stranger.status).toBe(400)
    expect(stranger.body.error).toBe('NoStanding')

    const malformed = await check(ERIN, 'not a key', erinToken)
    expect(malformed.status).toBe(400)
  })

  it('opens the space the bought version named, for the buyer only', async () => {
    expect((await access(TOUR_SPACE, ERIN)).body).toEqual({ read: true, write: false })
    // Anna subscribes to Ben, but the tour space is sold, not mapped to a tier.
    expect((await access(TOUR_SPACE, ANNA)).body).toEqual({ read: false, write: false })
  })

  // Carol's space is managed by the same issuer, and its policy names the
  // issuer, not Ben: a product of Ben's must not sell her space.
  it("refuses a product naming another account's space, and never opens one", async () => {
    const bundle = tour({ spaces: [TOUR_SPACE, CAROL_SPACE] })
    const refused = await buy('3kf2a7xqzlk2a', bundle, FRANK)
    expect(refused.status).toBe(400)
    expect(refused.body.error).toBe('ProductRefused')

    // Even a purchase that named it: Carol's space answers from Carol's products only.
    const HANS = 'did:plc:hhhhhhhhhhhhhhhhhhhhhhhh'
    issuer.ledger.buy({ subject: HANS, creator: BEN, product: '3kf2a7xqzlk2h', spaces: [CAROL_SPACE] })
    expect((await access(CAROL_SPACE, HANS, carolKey, CAROL)).body).toEqual({ read: false, write: false })

    expect((await buy('3kf2a7xqzlk2a', ticket(), FRANK)).status).toBe(200)
  })

  it('pages product cards and repeats memberships on every page', async () => {
    await post('/admin/entitlements', { subject: FRANK, creator: BEN, tier: 'gold' })
    for (const key of ['3kf2a7xqzlk2b', '3kf2a7xqzlk2c', '3kf2a7xqzlk2d', '3kf2a7xqzlk2e']) {
      expect((await buy(key, ticket(), FRANK)).status).toBe(200)
    }
    const frankToken = issuer.createSession(FRANK)
    const seen: string[] = []
    const sizes: number[] = []
    let cursor: string | undefined
    do {
      const { status, body } = await get(`${CREDS}?limit=2${cursor ? `&cursor=${cursor}` : ''}`, frankToken)
      expect(status).toBe(200)
      expect(body.credentials).toHaveLength(1)
      sizes.push(body.productCredentials.length)
      seen.push(...body.productCredentials.map((c: { product: string }) => c.product))
      cursor = body.cursor
    } while (cursor)
    expect(sizes).toEqual([2, 2, 1])
    expect(seen).toEqual(['3kf2a7xqzlk2a', '3kf2a7xqzlk2b', '3kf2a7xqzlk2c', '3kf2a7xqzlk2d', '3kf2a7xqzlk2e'])
  })

  it('refuses a page size outside 1–500 and a cursor it never gave out', async () => {
    for (const q of ['limit=0', 'limit=501', 'limit=two', 'cursor=abc', 'cursor=0']) {
      expect((await get(`${CREDS}?${q}`, erinToken)).status).toBe(400)
    }
    expect((await get(`${CREDS}?limit=500`, erinToken)).status).toBe(200)
  })

  it('refuses what SPEC §2.4 says it must not sell', async () => {
    const refused = [
      await buy(TOUR, tour({ issuer: 'did:web:other-issuer.example' })),
      await buy(TOUR, tour({ archived: true })),
      await buy('3kf2a7xqzlk2f', tour()), // keyed by a TID although it opens one of Ben's spaces
      await buy(TOUR, tour({ prices: [{ value: 500, currency: 'EUR', period: 'month' }] })),
      await buy('3kf2a7xqzlk2g', ticket(), ERIN, CAROL), // Carol has published no offer naming us
    ]
    for (const r of refused) {
      expect(r.status).toBe(400)
      expect(r.body.error).toBe('ProductRefused')
    }
    issuer.registerOffer(CAROL, { authorizedIssuers: ['did:web:other-issuer.example'] })
    expect((await buy('3kf2a7xqzlk2g', ticket(), ERIN, CAROL)).body.error).toBe('ProductRefused')
  })

  it('a refund ends the purchase: no more cards, checks and the space close', async () => {
    expect((await post('/admin/refund', { subject: ERIN, creator: BEN, product: TOUR })).status).toBe(200)
    expect((await get(CREDS, erinToken)).body.productCredentials).toEqual([])
    expect((await check(ERIN, TOUR, erinToken)).body).toEqual({ active: false })
    expect((await access(TOUR_SPACE, ERIN)).body.read).toBe(false)
  })

  it('a chargeback on one product leaves the buyer\'s others alone', async () => {
    const frankToken = issuer.createSession(FRANK)
    const res = await post('/admin/chargeback', { subject: FRANK, creator: BEN, product: '3kf2a7xqzlk2b' })
    expect(res.status).toBe(200)
    const { body } = await get(CREDS, frankToken)
    expect(body.productCredentials.map((c: { product: string }) => c.product)).toEqual([
      '3kf2a7xqzlk2a', '3kf2a7xqzlk2c', '3kf2a7xqzlk2d', '3kf2a7xqzlk2e',
    ])
    expect(body.credentials).toHaveLength(1) // his membership is untouched
  })
})
