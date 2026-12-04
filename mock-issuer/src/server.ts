import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { randomBytes } from 'node:crypto'
import {
  createEntitlementCredential,
  createVoucher,
  isRecordKey,
  whyNotForSale,
  type ProductRecord,
  type ProductRefusal,
} from '@atproto-payments/attest-core'
import { Ledger } from './ledger.js'
import { ServiceAuthError, verifyServiceJwt } from './service-auth.js'
import type { IssuerIdentity } from './identity.js'

const GET_CREDENTIALS = 'network.eurosky.payments.getCredentials'
const CHECK_ENTITLEMENT = 'network.eurosky.payments.checkEntitlement'
const CHECK_ACCESS = 'com.atproto.managedspace.checkAccess'

export interface MockIssuer {
  server: Server
  ledger: Ledger
  identity: IssuerIdentity
  /** Create a bearer session acting as `did` (what OAuth provides in real life). */
  createSession(did: string): string
  /** Register a service's key so its inter-service JWTs verify. */
  registerService(did: string, didKey: string): void
  /**
   * Register the creator's offer facts the issuer needs: `authorizedServices`
   * for query standing, `authorizedIssuers` for selling their products.
   */
  registerOffer(creator: string, offer: { authorizedServices?: string[]; authorizedIssuers?: string[] }): void
}

/** What the issuer knows of a creator's offer record. */
interface OfferFacts {
  authorizedServices: string[]
  authorizedIssuers: string[]
}

/** Product cards per getCredentials page, unless the caller asks (lexicon default and cap). */
const DEFAULT_PRODUCT_PAGE = 100
const MAX_PRODUCT_PAGE = 500

/** What the checkout tells the app that sent the buyer (SPEC §2.4: it SHOULD say why). */
const REFUSALS: Record<ProductRefusal, string> = {
  OTHER_ISSUER: 'the product names another issuer',
  ISSUER_NOT_AUTHORIZED: "the creator's offer does not list the issuer the product names",
  ARCHIVED: 'the product is archived',
  FOREIGN_SPACE: "the product names a space of another account, which its creator cannot sell",
  WRONG_KEY: 'the product is not under the record key SPEC §2.4 requires',
  NO_PRICE: 'the product has no one-off price to charge',
}

const json = (res: ServerResponse, status: number, body: unknown): void => {
  const payload = JSON.stringify(body)
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) })
  res.end(payload)
}

const xrpcError = (res: ServerResponse, status: number, error: string, message: string): void =>
  json(res, status, { error, message })

const readBody = async (req: IncomingMessage): Promise<Record<string, unknown>> => {
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(chunk as Buffer)
  if (chunks.length === 0) return {}
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    return {}
  }
}

const isDid = (s: unknown): s is string => typeof s === 'string' && s.startsWith('did:') && s.length > 8

/** A card's `exp`, as the convenience copy getCredentials returns beside it. */
const expiresAtOf = (token: string): string => {
  const { exp } = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'))
  return new Date(exp * 1000).toISOString()
}

/**
 * Authority DID of a space: at:space/{spaceDid}/{spaceType}/{skey}. Hosts send
 * nothing else since the spaces alpha's 2026-11-24 release, so the earlier
 * at://{spaceDid}/space/… is refused like any other malformed space.
 */
const spaceAuthority = (space: string): string | null => {
  const m = /^at:space\/(did:[a-z]+:[^/]+)\/[^/]+\/[^/]+$/.exec(space)
  return m ? m[1] : null
}

export const createMockIssuer = (identity: IssuerIdentity): MockIssuer => {
  const ledger = new Ledger()
  const sessions = new Map<string, string>() // bearer token → DID
  const serviceKeys = new Map<string, string>() // service DID → did:key
  const offers = new Map<string, OfferFacts>() // creator DID → offer facts

  const bearerDid = (req: IncomingMessage): string | null => {
    const auth = req.headers.authorization
    if (!auth?.startsWith('Bearer ')) return null
    return sessions.get(auth.slice('Bearer '.length)) ?? null
  }

  const serviceCaller = async (req: IncomingMessage, lxm: string): Promise<string | null> => {
    const auth = req.headers.authorization
    if (!auth?.startsWith('Bearer ')) return null
    try {
      return await verifyServiceJwt(auth.slice('Bearer '.length), {
        // The spaces PDS addresses a managing app by its full service
        // identifier (did#fragment); direct callers may use the bare DID.
        expectedAud: (aud) => aud === identity.did || aud.startsWith(`${identity.did}#`),
        expectedLxm: lxm,
        resolveDidKey: (iss) => serviceKeys.get(iss) ?? null,
      })
    } catch (err) {
      if (err instanceof ServiceAuthError) return null
      throw err
    }
  }

  const mintCredential = (subject: string, creator: string, tier: string, periodEnd?: Date) =>
    createEntitlementCredential({
      signer: identity.keypair,
      kid: identity.kid,
      sub: subject,
      ctx: { creator, tier },
      periodEnd,
    })

  /** A product card: no paid period, so 7 days, reissued while the purchase stands. */
  const mintProductCredential = (subject: string, creator: string, product: string) =>
    createEntitlementCredential({
      signer: identity.keypair,
      kid: identity.kid,
      sub: subject,
      ctx: { creator, product },
    })

  /**
   * Why this issuer will not sell a product, or null when it will: the
   * refusals SPEC §2.4 makes a MUST, plus the record's own rules. A real
   * checkout reads the record from the creator's repo at this moment; the
   * mock is handed it.
   */
  const refusalFor = (creator: string, rkey: string, record: ProductRecord): string | null => {
    const why = whyNotForSale(record, { creator, rkey, offer: offers.get(creator) ?? null, issuer: identity.did })
    return why === null ? null : REFUSALS[why]
  }

  const server = createServer((req, res) => {
    void handle(req, res).catch((err) => {
      console.error('unhandled', err)
      if (!res.headersSent) xrpcError(res, 500, 'InternalServerError', 'unexpected failure')
    })
  })

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const url = new URL(req.url ?? '/', 'http://mock')
    const { pathname } = url

    // ── XRPC: getCredentials — the supporter, and nobody else ─────────────
    // Two ways to be the supporter (SPEC §5.0): a session this issuer minted,
    // or a service-auth token the supporter's OWN PDS signed. The second is
    // the floor every issuer must accept, and the reason an app needs nothing
    // from us before it can ask on its user's behalf.
    if (req.method === 'GET' && pathname === `/xrpc/${GET_CREDENTIALS}`) {
      const subject = bearerDid(req) ?? (await serviceCaller(req, GET_CREDENTIALS))
      if (!subject) return xrpcError(res, 401, 'AuthenticationRequired', 'a supporter session is required')
      const creatorFilter = url.searchParams.get('creator') ?? undefined
      const limitParam = url.searchParams.get('limit')
      const limit = limitParam === null ? DEFAULT_PRODUCT_PAGE : Number(limitParam)
      if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PRODUCT_PAGE) {
        return xrpcError(res, 400, 'InvalidRequest', `limit must be an integer from 1 to ${MAX_PRODUCT_PAGE}`)
      }
      const cursor = url.searchParams.get('cursor')
      if (cursor !== null && !/^[1-9][0-9]{0,14}$/.test(cursor)) {
        return xrpcError(res, 400, 'InvalidRequest', 'cursor is not one this issuer gave out')
      }

      // Memberships: all of them, on every page.
      const active = ledger
        .activeAll(subject)
        .filter((e) => !creatorFilter || e.creator === creatorFilter)
      const credentials = await Promise.all(
        active.map(async (e) => {
          const token = await mintCredential(subject, e.creator, e.tier, e.periodEnd)
          return { token, creator: e.creator, tier: e.tier, expiresAt: expiresAtOf(token) }
        }),
      )

      // Products: a page at a time, since a buyer may own hundreds.
      const page = ledger.ownedPage(subject, {
        creator: creatorFilter,
        limit,
        after: cursor === null ? undefined : Number(cursor),
      })
      const productCredentials = await Promise.all(
        page.purchases.map(async (p) => {
          const token = await mintProductCredential(subject, p.creator, p.product)
          return { token, creator: p.creator, product: p.product, expiresAt: expiresAtOf(token) }
        }),
      )
      return json(res, 200, { credentials, productCredentials, ...(page.cursor ? { cursor: page.cursor } : {}) })
    }

    // ── XRPC: checkEntitlement — standing required (SPEC §5.2) ────────────
    if (req.method === 'GET' && pathname === `/xrpc/${CHECK_ENTITLEMENT}`) {
      const subject = url.searchParams.get('subject')
      const creator = url.searchParams.get('creator')
      const tier = url.searchParams.get('tier') ?? undefined
      const product = url.searchParams.get('product') ?? undefined
      if (!isDid(subject) || !isDid(creator)) {
        return xrpcError(res, 400, 'InvalidRequest', 'subject and creator must be DIDs')
      }
      if (product !== undefined && !isRecordKey(product)) {
        return xrpcError(res, 400, 'InvalidRequest', 'product must be a record key')
      }

      let standing = bearerDid(req) === subject
      if (!standing) {
        const caller = await serviceCaller(req, CHECK_ENTITLEMENT)
        // (a) the subject, proven by their own PDS rather than by a session
        // we issued; or (b) a service the creator designated.
        standing =
          caller === subject ||
          (caller !== null && (offers.get(creator)?.authorizedServices.includes(caller) ?? false))
      }
      if (!standing) {
        // Uniform: no hint whether the subject or any entitlement exists.
        return xrpcError(res, 400, 'NoStanding', 'caller has no standing for this query')
      }

      // A product is owned, not paid through a period: no tier, no expiresAt.
      if (product !== undefined) {
        return json(res, 200, { active: ledger.owned(subject, creator, product) !== null })
      }

      const entitlement = ledger.active(subject, creator)
      if (!entitlement || (tier && entitlement.tier !== tier)) return json(res, 200, { active: false })
      return json(res, 200, {
        active: true,
        tier: entitlement.tier,
        ...(entitlement.periodEnd ? { expiresAt: entitlement.periodEnd.toISOString() } : {}),
      })
    }

    // ── XRPC: managedspace checkAccess — the managing-app socket ──────────
    // Query per the permissioned-data branch lexicon: params space/repo?/
    // clientId?, output {read, write}, service-authed by the space authority.
    // It was checkUserAccess (user/access in, {authorized} out) until the
    // alpha's 2026-11-12 release, and com.atproto.simplespace before 2026-10-29.
    if (req.method === 'GET' && pathname === `/xrpc/${CHECK_ACCESS}`) {
      const space = url.searchParams.get('space')
      // Optional: a credential asked for without a delegation token reaches us
      // naming nobody, which is a request to read the space anonymously.
      const repo = url.searchParams.get('repo')
      if (typeof space !== 'string') {
        return xrpcError(res, 400, 'InvalidRequest', 'space (space-ref) is required')
      }
      const authority = spaceAuthority(space)
      if (!authority) return xrpcError(res, 400, 'InvalidRequest', 'space is not a valid space reference')
      // Only the space's own authority may ask (it calls us at credential-mint time).
      const caller = await serviceCaller(req, CHECK_ACCESS)
      if (caller !== authority) {
        return xrpcError(res, 401, 'AuthenticationRequired', 'caller is not the space authority')
      }
      // Only reading is a payments question. A subscription buys entry to a
      // creator's space, never the right to put records in it — and the
      // creator writes as the space's own authority, whom the host admits
      // without asking anyone. So `write` is always false, and nobody reads a
      // gated space without naming who they are.
      // Two things open it: a standing subscription with the creator the
      // space is mapped to, or a purchase whose version named the space
      // (SPEC §2.4), from that same authority — a product opens only its own
      // creator's spaces.
      const creator = ledger.creatorForSpace(space)
      const read =
        isDid(repo) &&
        ((creator !== undefined && ledger.active(repo, creator) !== null) ||
          ledger.opensSpace(repo, space, authority))
      return json(res, 200, { read, write: false })
    }

    // ── Admin surface (demo-only, unauthenticated, bind to localhost) ─────
    if (pathname.startsWith('/admin/')) {
      const body = req.method === 'POST' ? await readBody(req) : {}
      switch (`${req.method} ${pathname}`) {
        case 'GET /admin/identity':
          return json(res, 200, { did: identity.did, kid: identity.kid, didKey: identity.didKey })
        case 'GET /admin/state':
          return json(res, 200, ledger.snapshot())
        case 'POST /admin/sessions': {
          if (!isDid(body.did)) return xrpcError(res, 400, 'InvalidRequest', 'did required')
          const token = randomBytes(16).toString('hex')
          sessions.set(token, body.did)
          return json(res, 200, { token, did: body.did })
        }
        case 'POST /admin/services': {
          if (!isDid(body.did) || typeof body.didKey !== 'string') {
            return xrpcError(res, 400, 'InvalidRequest', 'did and didKey required')
          }
          serviceKeys.set(body.did, body.didKey)
          return json(res, 200, { ok: true })
        }
        case 'POST /admin/offers': {
          if (!isDid(body.creator)) return xrpcError(res, 400, 'InvalidRequest', 'creator required')
          const services = Array.isArray(body.authorizedServices) ? body.authorizedServices : []
          const issuers = Array.isArray(body.authorizedIssuers) ? body.authorizedIssuers : []
          offers.set(body.creator, {
            authorizedServices: services.filter(isDid),
            authorizedIssuers: issuers.filter(isDid),
          })
          return json(res, 200, { ok: true })
        }
        case 'POST /admin/entitlements': {
          const { subject, creator, tier } = body
          if (!isDid(subject) || !isDid(creator) || typeof tier !== 'string') {
            return xrpcError(res, 400, 'InvalidRequest', 'subject, creator, tier required')
          }
          const periodEnd = typeof body.periodEnd === 'string' ? new Date(body.periodEnd) : undefined
          return json(res, 200, {
            ok: true,
            entitlement: ledger.settle({ subject, creator, tier, periodEnd }),
          })
        }
        case 'POST /admin/lapse':
        case 'POST /admin/chargeback': {
          const { subject, creator, product } = body
          if (!isDid(subject) || !isDid(creator)) {
            return xrpcError(res, 400, 'InvalidRequest', 'subject and creator required')
          }
          // With `product`, the chargeback reverses that purchase instead.
          if (product !== undefined && (pathname === '/admin/lapse' || !isRecordKey(product))) {
            return xrpcError(res, 400, 'InvalidRequest', 'only a chargeback takes a product, and it must be a record key')
          }
          const found =
            pathname === '/admin/lapse'
              ? ledger.lapse(subject, creator)
              : isRecordKey(product)
                ? ledger.reverse(subject, creator, product, 'chargeback')
                : ledger.chargeback(subject, creator)
          return json(res, found ? 200 : 404, { ok: found })
        }
        case 'POST /admin/purchases': {
          // The mock's checkout: handed the product record as read at this
          // moment, it sells or refuses, then keeps the version bought.
          const { subject, creator, product, record, cid } = body
          if (!isDid(subject) || !isDid(creator) || !isRecordKey(product)) {
            return xrpcError(res, 400, 'InvalidRequest', 'subject, creator and product (a record key) required')
          }
          if (typeof record !== 'object' || record === null || !Array.isArray((record as ProductRecord).prices)) {
            return xrpcError(res, 400, 'InvalidRequest', 'record (the product record, with its prices) required')
          }
          const refusal = refusalFor(creator, product, record as ProductRecord)
          if (refusal) return xrpcError(res, 400, 'ProductRefused', refusal)
          const named = (record as ProductRecord).spaces
          const spaces = Array.isArray(named) ? named.filter((s): s is string => typeof s === 'string') : []
          return json(res, 200, {
            ok: true,
            purchase: ledger.buy({ subject, creator, product, spaces, cid: typeof cid === 'string' ? cid : undefined }),
          })
        }
        case 'POST /admin/refund': {
          const { subject, creator, product } = body
          if (!isDid(subject) || !isDid(creator) || !isRecordKey(product)) {
            return xrpcError(res, 400, 'InvalidRequest', 'subject, creator and product required')
          }
          const found = ledger.reverse(subject, creator, product, 'refunded')
          return json(res, found ? 200 : 404, { ok: found })
        }
        case 'POST /admin/spaces': {
          if (typeof body.space !== 'string' || !isDid(body.creator)) {
            return xrpcError(res, 400, 'InvalidRequest', 'space and creator required')
          }
          ledger.mapSpace(body.space, body.creator)
          return json(res, 200, { ok: true })
        }
        case 'POST /admin/voucher': {
          const { subject, creator } = body
          if (!isDid(subject) || !isDid(creator)) {
            return xrpcError(res, 400, 'InvalidRequest', 'subject and creator required')
          }
          const token = await createVoucher({
            signer: identity.keypair,
            kid: identity.kid,
            sub: subject,
            crt: creator,
            tn: typeof body.tierName === 'string' ? body.tierName : undefined,
          })
          return json(res, 200, { token })
        }
      }
      return xrpcError(res, 404, 'NotFound', 'unknown admin endpoint')
    }

    return xrpcError(res, 404, 'MethodNotImplemented', `unknown route ${req.method} ${pathname}`)
  }

  return {
    server,
    ledger,
    identity,
    createSession: (did) => {
      const token = randomBytes(16).toString('hex')
      sessions.set(token, did)
      return token
    },
    registerService: (did, didKey) => void serviceKeys.set(did, didKey),
    registerOffer: (creator, offer) =>
      void offers.set(creator, {
        authorizedServices: offer.authorizedServices ?? [],
        authorizedIssuers: offer.authorizedIssuers ?? [],
      }),
  }
}
