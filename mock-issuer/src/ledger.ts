export type EntitlementStatus = 'active' | 'lapsed' | 'chargeback'

export interface Entitlement {
  subject: string
  creator: string
  tier: string
  periodEnd?: Date
  status: EntitlementStatus
}

/** A purchase stands until a refund or a chargeback reverses it. */
export type PurchaseStatus = 'owned' | 'refunded' | 'chargeback'

/** Something bought once (SPEC §2.4): owned for good, never paid through a period. */
export interface Purchase {
  subject: string
  creator: string
  /** The product's record key in the creator's repo. */
  product: string
  /** Spaces the version bought named: what the purchase opens for good. */
  spaces: string[]
  /** CID of the version bought, as the checkout kept it. */
  cid?: string
  purchasedAt: Date
  /** Order of purchase within this ledger; what a page cursor carries. */
  seq: number
  status: PurchaseStatus
}

/** One page of a buyer's purchases, in a stable order. */
export interface PurchasePage {
  purchases: Purchase[]
  /** Where the next page starts; absent on the last page. */
  cursor?: string
}

const key = (subject: string, creator: string) => `${subject} ${creator}`
const purchaseKey = (subject: string, creator: string, product: string) => `${subject} ${creator} ${product}`

/**
 * The fake ledger: what a real issuer keeps in its regulated, private
 * database. Nothing here ever appears on the protocol — that is the point.
 */
export class Ledger {
  private entitlements = new Map<string, Entitlement>()
  /** space URI → creator DID whose subscription gates that space. */
  private spaceCreators = new Map<string, string>()
  private purchases = new Map<string, Purchase>()
  private nextSeq = 1

  settle(input: { subject: string; creator: string; tier: string; periodEnd?: Date }): Entitlement {
    const entitlement: Entitlement = { ...input, status: 'active' }
    this.entitlements.set(key(input.subject, input.creator), entitlement)
    return entitlement
  }

  lapse(subject: string, creator: string): boolean {
    const e = this.entitlements.get(key(subject, creator))
    if (!e) return false
    e.status = 'lapsed'
    return true
  }

  chargeback(subject: string, creator: string): boolean {
    const e = this.entitlements.get(key(subject, creator))
    if (!e) return false
    e.status = 'chargeback'
    return true
  }

  /** The single source of truth for "is this person paying right now?". */
  active(subject: string, creator: string, now = new Date()): Entitlement | null {
    const e = this.entitlements.get(key(subject, creator))
    if (!e || e.status !== 'active') return null
    if (e.periodEnd && e.periodEnd.getTime() <= now.getTime()) return null
    return e
  }

  activeAll(subject: string, now = new Date()): Entitlement[] {
    const out: Entitlement[] = []
    for (const e of this.entitlements.values()) {
      if (e.subject === subject && this.active(subject, e.creator, now)) out.push(e)
    }
    return out
  }

  buy(input: { subject: string; creator: string; product: string; spaces: string[]; cid?: string }): Purchase {
    const purchase: Purchase = { ...input, purchasedAt: new Date(), seq: this.nextSeq++, status: 'owned' }
    this.purchases.set(purchaseKey(input.subject, input.creator, input.product), purchase)
    return purchase
  }

  /** Reverse a purchase: its cards stop renewing and its spaces close. */
  reverse(subject: string, creator: string, product: string, status: 'refunded' | 'chargeback'): boolean {
    const p = this.purchases.get(purchaseKey(subject, creator, product))
    if (!p) return false
    p.status = status
    return true
  }

  owned(subject: string, creator: string, product: string): Purchase | null {
    const p = this.purchases.get(purchaseKey(subject, creator, product))
    return p?.status === 'owned' ? p : null
  }

  /**
   * A buyer's standing purchases, oldest first, a page at a time. The cursor
   * is the last purchase's sequence number, so a purchase made between pages
   * neither repeats nor shifts what follows: it joins the end.
   */
  ownedPage(subject: string, opts: { creator?: string; limit: number; after?: number }): PurchasePage {
    const after = [...this.purchases.values()]
      .filter((p) => p.subject === subject && p.status === 'owned')
      .filter((p) => !opts.creator || p.creator === opts.creator)
      .filter((p) => opts.after === undefined || p.seq > opts.after)
      .sort((a, b) => a.seq - b.seq)
    const page = after.slice(0, opts.limit)
    return after.length > opts.limit
      ? { purchases: page, cursor: String(page[page.length - 1].seq) }
      : { purchases: page }
  }

  /**
   * Whether a standing purchase opens this space for `subject`. Only a space
   * of the product's own creator opens: the space's authority, who asks, is
   * the one whose product was bought.
   */
  opensSpace(subject: string, space: string, authority: string): boolean {
    for (const p of this.purchases.values()) {
      if (p.subject === subject && p.creator === authority && p.status === 'owned' && p.spaces.includes(space)) {
        return true
      }
    }
    return false
  }

  mapSpace(space: string, creator: string): void {
    this.spaceCreators.set(space, creator)
  }

  creatorForSpace(space: string): string | undefined {
    return this.spaceCreators.get(space)
  }

  snapshot() {
    return {
      entitlements: [...this.entitlements.values()].map((e) => ({
        ...e,
        periodEnd: e.periodEnd?.toISOString(),
      })),
      spaces: Object.fromEntries(this.spaceCreators),
      purchases: [...this.purchases.values()].map((p) => ({ ...p, purchasedAt: p.purchasedAt.toISOString() })),
    }
  }
}
