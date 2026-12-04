import { describe, expect, it } from 'vitest'
import { coverageFor } from '../src/offer.js'
import {
  hasRequiredProductKey,
  isProductForSale,
  whyNotForSale,
  isRecordKey,
  productKeyForSpace,
  purchasableProductPrices,
  spaceForProductKey,
} from '../src/product.js'
import type { OfferRecord, ProductRecord } from '../src/types.js'

const ISSUER = 'did:web:pay.example.com'
const BEN = 'did:plc:bbbbbbbbbbbbbbbbbbbbbbbb'
const CAROL = 'did:plc:cccccccccccccccccccccccc'
const SPACE = `at:space/${BEN}/com.example.tour/3kf2a7xqzlk2c`
const KEY = 'com.example.tour:3kf2a7xqzlk2c'
const TID = '3kf2a7xqzlk2d'

const tour = (over: Partial<ProductRecord> = {}): ProductRecord => ({
  name: 'Hidden courtyards',
  issuer: ISSUER,
  spaces: [SPACE],
  prices: [{ value: 500, currency: 'EUR', period: 'once' }],
  createdAt: '2026-12-04T00:00:00.000Z',
  ...over,
})

const offer = (issuers: string[]): OfferRecord => ({
  tiers: [],
  authorizedIssuers: issuers,
  createdAt: '2026-12-04T00:00:00.000Z',
})

describe('record keys', () => {
  it('accepts what atproto accepts and nothing else', () => {
    expect(isRecordKey(KEY)).toBe(true)
    expect(isRecordKey(TID)).toBe(true)
    expect(isRecordKey('self')).toBe(true)
    for (const bad of ['', '.', '..', 'has space', 'a/b', 'x'.repeat(513), 42, undefined]) {
      expect(isRecordKey(bad)).toBe(false)
    }
    expect(isRecordKey('x'.repeat(512))).toBe(true)
  })
})

describe('a space and its product key (SPEC §2.4)', () => {
  it('keys a product by its space: {spaceType}:{skey}', () => {
    expect(productKeyForSpace(SPACE)).toBe(KEY)
  })

  // Offers published before 2026-11-24 carry the earlier form; it is the same space.
  it('reads the earlier space address too', () => {
    expect(productKeyForSpace(`at://${BEN}/space/com.example.tour/3kf2a7xqzlk2c`)).toBe(KEY)
  })

  it('splits the key back at its first colon', () => {
    expect(spaceForProductKey(BEN, KEY)).toBe(SPACE)
    expect(spaceForProductKey(BEN, 'com.example.tour:a:b')).toBe(`at:space/${BEN}/com.example.tour/a:b`)
  })

  it('finds no space behind a TID-keyed product', () => {
    expect(spaceForProductKey(BEN, TID)).toBeNull()
    expect(spaceForProductKey(BEN, ':x')).toBeNull()
    expect(spaceForProductKey(BEN, 'x:')).toBeNull()
  })

  it('has no key for something that is not a space, or a space too long to key', () => {
    expect(productKeyForSpace(`at://${BEN}/com.example.tour/3kf2a7xqzlk2c`)).toBeNull()
    expect(productKeyForSpace(`at:space/${BEN}/com.example.tour/${'k'.repeat(495)}`)).toBe(
      `com.example.tour:${'k'.repeat(495)}`,
    )
    expect(productKeyForSpace(`at:space/${BEN}/com.example.tour/${'k'.repeat(496)}`)).toBeNull()
  })
})

describe('the key a product must sit under (SPEC §2.4)', () => {
  it('is the space key when the product opens exactly one of the creator\'s own spaces', () => {
    expect(hasRequiredProductKey(tour(), BEN, KEY)).toBe(true)
    expect(hasRequiredProductKey(tour({ spaces: [SPACE, SPACE] }), BEN, KEY)).toBe(true)
    expect(hasRequiredProductKey(tour(), BEN, TID)).toBe(false)
    expect(hasRequiredProductKey(tour(), BEN, 'com.example.tour:other')).toBe(false)
  })

  it('is a TID for a bundle, a ticket, or someone else\'s space', () => {
    const bundle = tour({ spaces: [SPACE, `at:space/${BEN}/com.example.tour/second`] })
    expect(hasRequiredProductKey(bundle, BEN, TID)).toBe(true)
    expect(hasRequiredProductKey(bundle, BEN, KEY)).toBe(false)
    expect(hasRequiredProductKey(tour({ spaces: undefined, kind: 'ticket' }), BEN, TID)).toBe(true)
    expect(hasRequiredProductKey(tour(), CAROL, TID)).toBe(true)
    expect(hasRequiredProductKey(tour(), CAROL, KEY)).toBe(false)
  })

  it('is nothing at all for a space too long to key: that space is not sold as a product', () => {
    const long = tour({ spaces: [`at:space/${BEN}/com.example.tour/${'k'.repeat(496)}`] })
    expect(hasRequiredProductKey(long, BEN, TID)).toBe(false)
  })
})

describe('what an app may sell (SPEC §2.4)', () => {
  it('sells only one-off prices that are not archived', () => {
    const prices = purchasableProductPrices(
      tour({
        prices: [
          { value: 500, currency: 'EUR' },
          { value: 400, currency: 'EUR', period: 'once', archived: true },
          { value: 600, currency: 'USD', period: 'once' },
          { value: 300, currency: 'GBP', period: 'month' },
        ],
      }),
    )
    expect(prices.map((p) => p.currency)).toEqual(['EUR', 'USD'])
  })

  const at = (o: OfferRecord | null, over: { rkey?: string; issuer?: string; creator?: string } = {}) => ({
    creator: BEN,
    rkey: KEY,
    offer: o,
    ...over,
  })

  it('sells a well-formed product whose issuer is on the creator\'s offer', () => {
    expect(whyNotForSale(tour(), at(offer([ISSUER])))).toBeNull()
    expect(isProductForSale(tour(), at(offer([ISSUER]), { issuer: ISSUER }))).toBe(true)
  })

  // The offer stays the single root of trust (SPEC §2).
  it('refuses while the creator\'s offer does not list the issuer the product names', () => {
    expect(whyNotForSale(tour(), at(offer(['did:web:other-issuer.example'])))).toBe('ISSUER_NOT_AUTHORIZED')
    expect(whyNotForSale(tour(), at(null))).toBe('ISSUER_NOT_AUTHORIZED')
  })

  it('has a checkout refuse a product that names another issuer', () => {
    const both = offer([ISSUER, 'did:web:other-issuer.example'])
    expect(whyNotForSale(tour(), at(both, { issuer: 'did:web:other-issuer.example' }))).toBe('OTHER_ISSUER')
  })

  it('refuses an archived product, or one with nothing left to charge', () => {
    expect(whyNotForSale(tour({ archived: true }), at(offer([ISSUER])))).toBe('ARCHIVED')
    const withdrawn = tour({ prices: [{ value: 500, currency: 'EUR', archived: true }] })
    expect(whyNotForSale(withdrawn, at(offer([ISSUER])))).toBe('NO_PRICE')
    const monthly = tour({ prices: [{ value: 500, currency: 'EUR', period: 'month' }] })
    expect(whyNotForSale(monthly, at(offer([ISSUER])))).toBe('NO_PRICE')
  })

  // A space's policy names an issuer, not a creator: without this, one of
  // the issuer's creators could sell another's space.
  it('refuses a product naming a space of another account', () => {
    const bundle = tour({ spaces: [SPACE, `at:space/${CAROL}/com.example.tour/3kf2a7xqzlk2c`] })
    expect(whyNotForSale(bundle, at(offer([ISSUER]), { rkey: TID }))).toBe('FOREIGN_SPACE')
    expect(whyNotForSale(tour({ spaces: ['not a space'] }), at(offer([ISSUER]), { rkey: TID }))).toBe('FOREIGN_SPACE')
  })

  it('refuses a product under the wrong key', () => {
    expect(whyNotForSale(tour(), at(offer([ISSUER]), { rkey: TID }))).toBe('WRONG_KEY')
    expect(whyNotForSale(tour({ spaces: undefined, kind: 'ticket' }), at(offer([ISSUER]), { rkey: TID }))).toBeNull()
  })

  it('computes coverage for a product as for a gated space (SPEC §2.1)', () => {
    const c = coverageFor(tour({ contentTypes: ['com.example.tour.stop', 'com.example.audio'] }), [
      'com.example.tour.stop',
    ])
    expect(c.ratio).toBe(0.5)
    expect(coverageFor(tour(), []).undeclared).toBe(true)
  })
})
