import type { OfferPrice, OfferRecord, ProductRecord } from './types.js'

/** Longest record key atproto allows. */
export const MAX_RECORD_KEY_LENGTH = 512

const RECORD_KEY = /^[A-Za-z0-9._:~-]+$/
const TID = /^[234567abcdefghij][234567abcdefghijklmnopqrstuvwxyz]{12}$/

/** Whether `s` is a valid atproto record key: what `ctx.product` carries. */
export function isRecordKey(s: unknown): s is string {
  return (
    typeof s === 'string' &&
    s.length > 0 &&
    s.length <= MAX_RECORD_KEY_LENGTH &&
    RECORD_KEY.test(s) &&
    s !== '.' &&
    s !== '..'
  )
}

interface SpaceAddress {
  authority: string
  spaceType: string
  skey: string
}

/**
 * Split a space address. Reads the current `at:space/{authority}/{type}/{skey}`
 * and the earlier `at://{authority}/space/{type}/{skey}`, which names the same
 * space (SPEC §2).
 */
function parseSpace(space: string): SpaceAddress | null {
  const m =
    /^at:space\/(did:[a-z]+:[^/]+)\/([^/]+)\/([^/]+)$/.exec(space) ??
    /^at:\/\/(did:[a-z]+:[^/]+)\/space\/([^/]+)\/([^/]+)$/.exec(space)
  if (!m) return null
  const [, authority, spaceType, skey] = m
  // An NSID holds no colon; that is what lets a product key split back.
  if (spaceType.includes(':')) return null
  return { authority, spaceType, skey }
}

/**
 * The record key of the product that sells exactly this space, in the space
 * authority's repo: `{spaceType}:{skey}` (SPEC §2.4). A client holding only a
 * space's address finds its price with one `getRecord` on this key, however
 * large the catalogue. Null when `space` is not a space address, or when the
 * key would run past 512 characters, in which case the space is not sold as a
 * product.
 */
export function productKeyForSpace(space: string): string | null {
  const parsed = parseSpace(space)
  if (!parsed) return null
  const key = `${parsed.spaceType}:${parsed.skey}`
  return isRecordKey(key) ? key : null
}

/**
 * The space a product key names, in `creator`'s own space namespace, or null
 * for a product keyed by a TID (a bundle, a ticket, a physical good).
 */
export function spaceForProductKey(creator: string, rkey: string): string | null {
  const at = rkey.indexOf(':')
  if (at <= 0 || at === rkey.length - 1) return null
  return `at:space/${creator}/${rkey.slice(0, at)}/${rkey.slice(at + 1)}`
}

/**
 * Whether a product sits under the record key SPEC §2.4 requires in
 * `creator`'s repo. A product whose `spaces` holds exactly one space, owned by
 * `creator`, MUST be keyed by that space; every other product uses a TID. A
 * space too long to key this way is not sold as a product, so no key passes.
 */
export function hasRequiredProductKey(product: ProductRecord, creator: string, rkey: string): boolean {
  const spaces = [...new Set(product.spaces ?? [])]
  const own = spaces.length === 1 ? parseSpace(spaces[0]) : null
  if (own && own.authority === creator) {
    const required = productKeyForSpace(spaces[0])
    return required !== null && rkey === required
  }
  return TID.test(rkey)
}

/**
 * Prices a buyer can be charged for a product (SPEC §2.4): not archived, and
 * one-off — `period` absent or `once`. An app MUST NOT sell any other.
 */
export function purchasableProductPrices(product: ProductRecord): OfferPrice[] {
  return product.prices.filter((p) => !p.archived && (p.period === undefined || p.period === 'once'))
}

/** Why a product cannot be sold, as SPEC §2.4 has an issuer refuse it. */
export type ProductRefusal =
  /** It names an issuer other than the one at whose checkout it is. */
  | 'OTHER_ISSUER'
  /** The creator's current offer does not list the issuer it names. */
  | 'ISSUER_NOT_AUTHORIZED'
  /** Withdrawn from sale. */
  | 'ARCHIVED'
  /** It names a space of another account, which its creator cannot sell. */
  | 'FOREIGN_SPACE'
  /** It is not under the record key SPEC §2.4 requires. */
  | 'WRONG_KEY'
  /** No unarchived one-off price to charge. */
  | 'NO_PRICE'

/** Where a product record was read, and by whom. */
export interface ProductSaleContext {
  /** DID of the creator whose repo holds the record. */
  creator: string
  /** The record's key in that repo. */
  rkey: string
  /** The creator's current offer record (its `authorizedIssuers` is all that is read), or null. */
  offer: Pick<OfferRecord, 'authorizedIssuers'> | null
  /** The issuer asking, at its own checkout. Omit when an app asks. */
  issuer?: string
}

/**
 * Why a product is not for sale, or null when it is (SPEC §2.4). These are
 * the refusals the spec makes a MUST, plus the record's own rules: an
 * issuer's checkout applies them to the record as read at checkout, and an
 * app applies them before showing a buy button. An issuer MAY still refuse
 * for its own reasons (terms, price band, a kind it cannot fulfil).
 */
export function whyNotForSale(product: ProductRecord, ctx: ProductSaleContext): ProductRefusal | null {
  if (ctx.issuer !== undefined && product.issuer !== ctx.issuer) return 'OTHER_ISSUER'
  if (!ctx.offer || !ctx.offer.authorizedIssuers.includes(product.issuer)) return 'ISSUER_NOT_AUTHORIZED'
  if (product.archived) return 'ARCHIVED'
  if ((product.spaces ?? []).some((s) => parseSpace(s)?.authority !== ctx.creator)) return 'FOREIGN_SPACE'
  if (!hasRequiredProductKey(product, ctx.creator, ctx.rkey)) return 'WRONG_KEY'
  if (purchasableProductPrices(product).length === 0) return 'NO_PRICE'
  return null
}

/** Whether a product is for sale: `whyNotForSale` finds nothing. */
export function isProductForSale(product: ProductRecord, ctx: ProductSaleContext): boolean {
  return whyNotForSale(product, ctx) === null
}
