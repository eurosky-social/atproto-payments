# @atproto-payments/attest-core

Reference implementation of the [payment attestation draft spec](../spec/SPEC.md): entitlement credentials (`ent+jwt`), badge vouchers (`entvch+jwt`), and the verification algorithm (SPEC §6). TypeScript, transport-free — DID resolution and offer- and product-record fetching are injected, so it runs identically in a client, a feed generator, or a test.

> Working package name. The final name follows the namespace decision (SPEC §11 Q2).

```ts
import {
  createEntitlementCredential, verifyEntitlementCredential, assertSubjectBinding,
} from '@atproto-payments/attest-core'

// Issuer side: mint a membership card when a payment settles.
const token = await createEntitlementCredential({
  signer,                                   // @atproto/crypto Keypair for the issuer's #payments_attest key
  kid: 'did:web:pay.example.com#payments_attest',
  sub: 'did:plc:…anna…',
  ctx: { creator: 'did:plc:…ben…', tier: 'gold' },
  periodEnd: subscriptionPeriodEnd,         // exp = min(now + 7d, periodEnd)
})

// …or a product card for something bought once (SPEC §2.4): no paid period, exp = now + 7d,
// reissued for as long as the purchase stands.
const card = await createEntitlementCredential({
  signer, kid, sub,
  ctx: { creator: 'did:plc:…ben…', product: 'com.example.tour:3kf2a7xqzlk2c' }, // the product's record key
})

// Verifier side (app or feed generator):
const claims = await verifyEntitlementCredential(token, {
  resolveVerificationMethod,                // (did, kid) -> did:key of the issuer's published key
  getOffer,                                 // (creatorDid) -> the creator's …payments.offer record
  getProduct,                               // (creatorDid, rkey) -> the creator's …payments.product record, or null
})
assertSubjectBinding(claims, authenticatedRequesterDid) // SPEC §6.5 — never skip
```

What the verifier enforces, per the spec: typ/alg checks, `ctx` naming exactly one of a tier and a product, the time window with ±5 min skew, signature against the issuer's DID-document key (with one uncached re-resolve on failure, for key rotation), `iss` ↔ `kid` consistency, issuer membership in the creator's current `authorizedIssuers` (with one uncached re-fetch on a miss), and for a product card, a product record under that key that names `iss` as its issuer (likewise re-fetched once). An archived product still verifies: buyers keep what they bought. Subject binding is a separate explicit call because it requires the caller's own authentication context.

**Products** (SPEC §2.4) come with the helpers an app or a checkout needs before any card exists:

- `productKeyForSpace(space)` — the record key of the product selling a space, `{spaceType}:{skey}`: one `getRecord` in the space authority's repo finds its price. `spaceForProductKey(creator, rkey)` goes back.
- `hasRequiredProductKey(product, creator, rkey)` — whether a product sits under the key the spec requires: its space's key when it opens exactly one of the creator's own spaces, a TID otherwise.
- `whyNotForSale(product, {creator, rkey, offer, issuer?})` — why SPEC §2.4 has a checkout refuse a product, or null: it names another issuer, the creator's offer does not list the one it names, it is archived, it names another account's space, it sits under the wrong key, or it has no one-off price. An app asks before showing a buy button (`isProductForSale`); a checkout passes its own DID as `issuer`. `purchasableProductPrices(product)` gives the prices that can be charged.
- `coverageFor` and its siblings take a product as they take a gated space.

- `npm test` — 81 tests including the committed-vectors round-trip
- `npm run vectors` — regenerate [vectors/v0.json](vectors/v0.json), the interop contract for other implementations (tokens are committed artifacts; ECDSA signing is not deterministic across runs)
