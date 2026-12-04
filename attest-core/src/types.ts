/** What a membership card grants: a tier of the creator's offer. SPEC §3.1. */
export interface MembershipContext {
  /** DID of the creator the entitlement is with. */
  creator: string
  /** Tier id from the creator's offer record. */
  tier: string
  product?: never
  /**
   * Space a tier unlocks (`at:space/{spaceDid}/{spaceType}/{skey}`).
   * Reserved for the Spaces integration (SPEC §10); absent in v1 credentials.
   */
  space?: string
}

/** What a product card grants: one product the supporter owns. SPEC §2.4, §3.1. */
export interface ProductContext {
  /** DID of the creator whose repo holds the product record. */
  creator: string
  /** The product's record key in the creator's repo. */
  product: string
  tier?: never
  /** Reserved for the Spaces integration (SPEC §10); absent in v1 credentials. */
  space?: string
}

/**
 * What an entitlement grants access to: exactly one of a tier and a product.
 * SPEC §1, §3.1.
 */
export type EntitlementContext = MembershipContext | ProductContext

/** Claims of an entitlement credential (`ent+jwt`). SPEC §3.1. */
export interface EntitlementClaims {
  /** Issuer DID. MUST match the DID portion of the header `kid`. */
  iss: string
  /** Supporter DID. */
  sub: string
  ctx: EntitlementContext
  /** Issued-at, Unix seconds. */
  iat: number
  /** Expiry, Unix seconds. ≤ iat + 7 days AND ≤ end of paid period; a product's ≤ iat + 7 days. */
  exp: number
  /** Unique token id. */
  jti: string
}

/** Claims of a badge voucher (`entvch+jwt`). SPEC §4. No `exp` by design. */
export interface VoucherClaims {
  /** Issuer DID. MUST match the DID portion of the header `kid`. */
  iss: string
  /** Supporter DID (the badge's repo owner). */
  sub: string
  /** Creator DID (the badge's `subject`). */
  crt: string
  /** Tier display name, if the badge names one. */
  tn?: string
  iat: number
  jti: string
}

/** Billing period of a display price. */
export type PricePeriod = 'month' | 'year' | 'once'

/** What shape of thing a tier is, so an app picks an interface. SPEC §2. */
export type TierKind = 'membership' | 'support' | 'digital' | 'physical'

/** Pay-what-you-want bounds. SPEC §2. */
export interface CustomAmount {
  enabled: boolean
  /** Smallest acceptable amount in minor units. */
  minimum?: number
  /** Largest acceptable amount in minor units. */
  maximum?: number
}

/**
 * An informational display price. A tier carries several — one per currency
 * and period — so a price can be superseded without repricing existing
 * subscribers. Never authoritative for billing (SPEC §2).
 */
export interface OfferPrice {
  /** Stable id within the tier; what an existing subscriber references. */
  lookupKey?: string
  /** Minor units. With `customAmount.enabled`, the suggested amount. */
  value: number
  currency: string
  period?: PricePeriod
  customAmount?: CustomAmount
  /** Withdrawn from sale. Retained, never deleted (SPEC §2). */
  archived?: boolean
  archivedAt?: string
}

/** One renderable line item of what a tier includes. Never authorization. */
export interface OfferBenefit {
  kind?: string
  label: string
}

/** A tier in a creator's offer record. */
export interface OfferTier {
  id: string
  name: string
  description?: string
  /** Absent means `membership` (SPEC §2). */
  kind?: TierKind
  benefits?: OfferBenefit[]
  prices?: OfferPrice[]
  /** Withdrawn from sale; outstanding credentials must still be honoured. */
  archived?: boolean
  archivedAt?: string
}

/** One gated space, and what opens it. SPEC §2, §2.1. */
export interface GatedSpace {
  /** `at:space/{authority}/{spaceType}/{recordKey}`. */
  space: string
  name: string
  description?: string
  /**
   * Lexicon ids of the record types this space holds. Advisory and
   * creator-declared: never an access rule (SPEC §2.1). Absent means
   * *unknown*, not *empty*.
   */
  contentTypes?: string[]
  /** Tier ids that open this space. Absent/empty means any entitlement does. */
  tiers?: string[]
}

/**
 * What an app earns from payments to this creator (SPEC §2.2).
 *
 * Deliberately silent on whose money it is: an issuer may carve it out of its
 * own take or have the creator fund it on top. A posted price either way —
 * nothing here is matched or auctioned.
 */
export interface AppShare {
  /** Basis points (100 = 1%). Issuers that let creators set it publish a band. */
  rate: number
  /** Months the origination share trails a conversion. Bounded by design. */
  originationWindowMonths?: number
  /** When `rate` begins to apply to delivery, where it can change at all. */
  effectiveFrom?: string
  /** Delivery rate in force until `effectiveFrom`, while a cut is pending.
   *  Absent on issuers whose rate is instance-wide. */
  previousRate?: number
}

/** The creator's public offer record (`…payments.offer`, rkey `self`). */
export interface OfferRecord {
  $type?: string
  tiers: OfferTier[]
  /** DIDs of issuers whose credentials apps should accept for this creator. */
  authorizedIssuers: string[]
  /** DIDs of services with checkEntitlement query standing. */
  authorizedServices?: string[]
  gatedSpaces?: GatedSpace[]
  appShare?: AppShare
  createdAt: string
}

/** What shape of thing a product is, so an app picks an interface. SPEC §2.4. */
export type ProductKind = 'digital' | 'ticket' | 'physical'

/** The event a ticket admits to. */
export interface ProductEvent {
  startsAt?: string
  endsAt?: string
  /** Where it takes place, as a ticket would print it. */
  venue?: string
}

/** A blob reference as a record carries it. */
export interface BlobRef {
  $type?: 'blob'
  ref: unknown
  mimeType: string
  size: number
}

/**
 * Something a creator sells once (`…payments.product`): one record per
 * product in the creator's repo, beside their offer (SPEC §2.4).
 */
export interface ProductRecord {
  $type?: string
  name: string
  description?: string
  /** Absent means `digital` (SPEC §2.4). */
  kind?: ProductKind
  /** The issuer that sells it. Must be in the creator's `authorizedIssuers`. */
  issuer: string
  /** Spaces a purchase opens for good (`at:space/{authority}/{spaceType}/{skey}`). */
  spaces?: string[]
  /** Lexicon ids the product's spaces hold. Advisory, as for gated spaces (SPEC §2.1). */
  contentTypes?: string[]
  /** One-off prices: `period` absent or `once`, at most one live price per currency. */
  prices: OfferPrice[]
  image?: BlobRef
  event?: ProductEvent
  /** Withdrawn from sale. Buyers keep what they bought (SPEC §2.4). */
  archived?: boolean
  archivedAt?: string
  createdAt: string
}

export interface ResolveOptions {
  /**
   * Bypass any cache and fetch fresh. The verifier sets this when retrying
   * after a signature failure (key rotation, SPEC §6.3) or after an
   * authorization miss on a possibly-stale offer (SPEC §7).
   */
  noCache?: boolean
}

/**
 * Environment the verifier runs against. Injected so the library stays
 * transport-free and tests never touch the network.
 */
export interface VerifierDeps {
  /**
   * Resolve a verification method to its public key as a did:key string.
   * `did` is the issuer DID, `kid` the full key id from the JWS header
   * (e.g. "did:web:pay.example.com#payments_attest").
   */
  resolveVerificationMethod(did: string, kid: string, opts?: ResolveOptions): Promise<string>
  /** Fetch a creator's offer record, or null if they have none. */
  getOffer(creatorDid: string, opts?: ResolveOptions): Promise<OfferRecord | null>
  /**
   * Fetch the product record under `rkey` in a creator's repo, or null if
   * there is none. Called only for product cards (SPEC §6 step 6); a verifier
   * that never honours products may answer null, and then rejects them.
   */
  getProduct(creatorDid: string, rkey: string, opts?: ResolveOptions): Promise<ProductRecord | null>
  /** Clock override for tests. Defaults to `() => new Date()`. */
  now?: () => Date
  /** Clock-skew tolerance in seconds. Defaults to 300 (SPEC §6.2). */
  skewSeconds?: number
}
