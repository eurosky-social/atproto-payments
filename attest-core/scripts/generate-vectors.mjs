// Generates the committed interop test vectors in vectors/v0.json.
// Run via `npm run vectors`. Keys and timestamps are fixed so the vector
// *inputs* are stable; ECDSA signatures are not deterministic across runs,
// so tokens are whatever this script produced when the file was committed —
// consumers verify the committed tokens, they do not re-derive them. A case
// whose header and claims are unchanged keeps its committed token, so adding
// a case does not re-sign the others.
import { readFile, mkdir, writeFile } from 'node:fs/promises'
import { isDeepStrictEqual } from 'node:util'
import { fileURLToPath } from 'node:url'
import { P256Keypair, Secp256k1Keypair } from '@atproto/crypto'
import { createEntitlementCredential, createVoucher, decodeCompact } from '../dist/index.js'
import { signCompact } from '../dist/jws.js'

const ISSUER = 'did:web:pay.example.com'
const KID = `${ISSUER}#payments_attest`
const ANNA = 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa'
const BEN = 'did:plc:bbbbbbbbbbbbbbbbbbbbbbbb'
const NOW = new Date('2026-08-01T00:00:00Z')

const SECP_PRIV = '1f9c6dcecf0429dcbf0be8db6d0d91b1f2c3d4e5f60718293a4b5c6d7e8f9012'
const P256_PRIV = '2a8b7c6d5e4f30211203f4e5d6c7b8a99887766554433221100ffeeddccbbaa0'

const offer = (issuers) => ({
  tiers: [{ id: 'gold', name: 'Gold' }],
  authorizedIssuers: issuers,
  createdAt: '2026-08-01T00:00:00.000Z',
})

// A creator who sells only products: an offer with no tiers, for the list of
// issuers (SPEC §2). The product is keyed by the one space it opens (§2.4).
const PRODUCT_KEY = 'com.example.tour:3kf2a7xqzlk2c'
const productOffer = (issuers) => ({ ...offer(issuers), tiers: [] })
const product = (issuer, over = {}) => ({
  name: 'Hidden courtyards of the old town',
  issuer,
  spaces: [`at:space/${BEN}/com.example.tour/3kf2a7xqzlk2c`],
  prices: [{ value: 500, currency: 'EUR', period: 'once' }],
  createdAt: '2026-08-01T00:00:00.000Z',
  ...over,
})

const out = fileURLToPath(new URL('../vectors/v0.json', import.meta.url))

/** Committed tokens by case name, if the file exists. */
const committedTokens = async () => {
  try {
    const { cases } = JSON.parse(await readFile(out, 'utf8'))
    return new Map(cases.map((c) => [c.name, c.token]))
  } catch {
    return new Map()
  }
}

/** The committed token when it signs exactly what `fresh` signs; else `fresh`. */
const keepCommitted = (committed, name, fresh) => {
  const old = committed.get(name)
  if (!old) return fresh
  const a = decodeCompact(old)
  const b = decodeCompact(fresh)
  return isDeepStrictEqual(a.header, b.header) && isDeepStrictEqual(a.payload, b.payload) ? old : fresh
}

const main = async () => {
  const secp = await Secp256k1Keypair.import(SECP_PRIV)
  const p256 = await P256Keypair.import(P256_PRIV)
  const base = { kid: KID, sub: ANNA, ctx: { creator: BEN, tier: 'gold' }, now: NOW }
  const productBase = { ...base, ctx: { creator: BEN, product: PRODUCT_KEY } }
  const week = 7 * 24 * 3600
  const iat = Math.floor(NOW.getTime() / 1000)

  const vectors = {
    description:
      'Interop vectors for the payment attestation draft spec. Verify each token with resolveVerificationMethod -> issuerDidKey, getOffer -> offer and getProduct -> product (absent means no record), at validation time verifyAt. Expected: OK or the listed error code.',
    spec: 'spec/SPEC.md v0.1',
    issuer: ISSUER,
    kid: KID,
    supporter: ANNA,
    creator: BEN,
    cases: [
      {
        name: 'valid-es256k',
        token: await createEntitlementCredential({ ...base, signer: secp, ttlSeconds: 7 * 24 * 3600, jti: 'vec-es256k-0001' }),
        issuerDidKey: secp.did(),
        offer: offer([ISSUER]),
        verifyAt: '2026-08-01T12:00:00Z',
        expected: 'OK',
      },
      {
        name: 'valid-es256',
        token: await createEntitlementCredential({ ...base, signer: p256, ttlSeconds: 7 * 24 * 3600, jti: 'vec-es256-0001' }),
        issuerDidKey: p256.did(),
        offer: offer([ISSUER]),
        verifyAt: '2026-08-01T12:00:00Z',
        expected: 'OK',
      },
      {
        name: 'expired',
        token: await createEntitlementCredential({ ...base, signer: secp, ttlSeconds: 3600, jti: 'vec-expired-0001' }),
        issuerDidKey: secp.did(),
        offer: offer([ISSUER]),
        verifyAt: '2026-08-02T00:00:00Z',
        expected: 'EXPIRED',
      },
      {
        name: 'issuer-not-authorized',
        token: await createEntitlementCredential({ ...base, signer: secp, ttlSeconds: 7 * 24 * 3600, jti: 'vec-unauth-0001' }),
        issuerDidKey: secp.did(),
        offer: offer(['did:web:other-issuer.example']),
        verifyAt: '2026-08-01T12:00:00Z',
        expected: 'ISSUER_NOT_AUTHORIZED',
      },
      {
        name: 'product-valid-es256k',
        token: await createEntitlementCredential({ ...productBase, signer: secp, ttlSeconds: week, jti: 'vec-product-0001' }),
        issuerDidKey: secp.did(),
        offer: productOffer([ISSUER]),
        product: product(ISSUER),
        verifyAt: '2026-08-01T12:00:00Z',
        expected: 'OK',
      },
      {
        name: 'product-archived-still-owned',
        token: await createEntitlementCredential({ ...productBase, signer: secp, ttlSeconds: week, jti: 'vec-product-0002' }),
        issuerDidKey: secp.did(),
        offer: productOffer([ISSUER]),
        product: product(ISSUER, { archived: true, archivedAt: '2026-08-01T06:00:00.000Z' }),
        verifyAt: '2026-08-01T12:00:00Z',
        expected: 'OK',
      },
      {
        name: 'product-sold-by-another-issuer',
        token: await createEntitlementCredential({ ...productBase, signer: secp, ttlSeconds: week, jti: 'vec-product-0003' }),
        issuerDidKey: secp.did(),
        offer: productOffer([ISSUER, 'did:web:other-issuer.example']),
        product: product('did:web:other-issuer.example'),
        verifyAt: '2026-08-01T12:00:00Z',
        expected: 'ISSUER_NOT_AUTHORIZED',
      },
      {
        name: 'product-not-found',
        token: await createEntitlementCredential({ ...productBase, signer: secp, ttlSeconds: week, jti: 'vec-product-0004' }),
        issuerDidKey: secp.did(),
        offer: productOffer([ISSUER]),
        product: null,
        verifyAt: '2026-08-01T12:00:00Z',
        expected: 'PRODUCT_NOT_FOUND',
      },
      {
        name: 'ctx-tier-and-product',
        token: await signCompact(
          { typ: 'ent+jwt', alg: secp.jwtAlg, kid: KID },
          { iss: ISSUER, sub: ANNA, ctx: { creator: BEN, tier: 'gold', product: PRODUCT_KEY }, iat, exp: iat + week, jti: 'vec-ctx-both-0001' },
          secp,
        ),
        issuerDidKey: secp.did(),
        offer: offer([ISSUER]),
        product: product(ISSUER),
        verifyAt: '2026-08-01T12:00:00Z',
        expected: 'INVALID_CLAIMS',
      },
      {
        name: 'voucher-valid-es256k',
        token: await createVoucher({ signer: secp, kid: KID, sub: ANNA, crt: BEN, tn: 'Gold', now: NOW, jti: 'vec-voucher-0001' }),
        issuerDidKey: secp.did(),
        offer: offer([ISSUER]),
        badge: { repoOwner: ANNA, subject: BEN },
        verifyAt: '2026-08-01T12:00:00Z',
        expected: 'OK',
      },
    ],
  }

  const committed = await committedTokens()
  for (const c of vectors.cases) c.token = keepCommitted(committed, c.name, c.token)

  await mkdir(fileURLToPath(new URL('../vectors/', import.meta.url)), { recursive: true })
  await writeFile(out, JSON.stringify(vectors, null, 2) + '\n')
  console.log(`wrote ${vectors.cases.length} vectors to ${out}`)
}

await main()
