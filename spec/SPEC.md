# Payment Attestations for ATProto — Draft Specification

**Status:** Draft v0.2 · 2026-09-04 · published for feedback and reconciliation with [attested.network](https://attested.network/). Nothing here is final; §11 lists the open questions.
**Namespace:** `network.eurosky.payments.*` — *provisional.* The final namespace and its steward (proposed: Eurosky as neutral home) are still tbd; nothing in this spec depends on the namespace choice.

## 1. Overview and terminology

This spec defines how a payment fact — *"this account holds a paid entitlement with that creator"* — is represented, proven, and (optionally) displayed on ATProto **without publishing financial relationships by default**. Design principle: **verifiability ≠ publicity.**

| Term | Meaning |
|---|---|
| **Creator** | Account offering paid tiers, products or both (identified by DID). |
| **Supporter** | Account paying for a tier or buying a product (identified by DID). |
| **Issuer** | A payment service that processes the money and issues credentials (identified by DID). Multiple issuers coexist; the creator designates which ones are authoritative. |
| **Entitlement** | The fact that a supporter currently holds a tier with a creator, or owns one of their products. |
| **Product** | Something a creator sells once: a deliverable that opens one or more spaces for good, a ticket, or a physical good (§2.4). |
| **Context (`ctx`)** | What an entitlement grants access to: `{creator, tier}` for a membership, `{creator, product}` for a product. Designed to later carry a space address (see §10). |
| **App** | A client that sells, displays, or both. It may **originate** a subscription (convert it) and **deliver** it (put the content in front of the supporter over time); these are separately compensated (§2.2). |
| **Coverage** | The fraction of a gated space's declared content types that a given app can render (§2.1). Coverage below 1 is legitimate and must be disclosed, not hidden. |

Four artifacts carry the design (lexicons in [lexicons/](lexicons/)):

1. **Offer record** — public, creator's repo: `network.eurosky.payments.offer`
2. **Product records** — public, creator's repo, one per thing sold once: `network.eurosky.payments.product` (§2.4)
3. **Entitlement credential** — private signed token, never in a repo (§3)
4. **Badge record** — public, supporter's repo, opt-in: `network.eurosky.payments.badge`

Plus one query API each for obtaining (`getCredentials`) and checking (`checkEntitlement`) entitlements.

## 2. The offer record

`at://{creator}/network.eurosky.payments.offer/self` — at most one per account (rkey `self`).

Normative points beyond the lexicon:

- **`authorizedIssuers` is the root of trust**, for products (§2.4) as for tiers. A credential from an issuer not on the creator's current list MUST be rejected regardless of signature validity. Consequence: a creator unilaterally revokes a compromised or rogue issuer by editing one record — distrust propagates network-wide at cache speed, with no issuer cooperation needed. A creator who sells only products publishes an offer with no tiers, for this list.
- **`authorizedServices` grants query standing only** (see §5). Listing a service implies no other authority.
- **Display prices are informational.** The issuer's checkout is the billing truth. Apps SHOULD render offer prices but MUST NOT treat them as a quote.
- **`gatedSpaces` is how a viewer finds a creator's gated spaces at all.** `com.atproto.space.listSpaces` answers only for the account making the call, so an app holding a supporter's session cannot enumerate the creator's spaces; the offer is the index. It is also where a space gets a human name, which the protocol does not give it (a space is addressed by type and record key alone). The list is informational: the space's own policy decides access, and an app MUST NOT infer entitlement from a space appearing here.
- **`gatedSpaces` is also how a refused reader learns that a space is for sale.** A space host answers a reader its policy refuses with `SpaceNotFound`, exactly as it answers for a space that does not exist, so the refusal alone cannot tell "not subscribed" from "gone". A client that gets `SpaceNotFound` for a space SHOULD ask the space's authority (the DID in the space URI) two things: whether a product is keyed by the space (§2.4), and whether its offer record lists the space in `gatedSpaces`. If either sells it, the client renders that sale; if neither does, it treats the space as not found. This works only where the authority publishes the offer, which today means a space owned by the creator's own account (§11 Q8).
- **`gatedSpaces[].space` is written in the current space-address form and read in either.** Issuers MUST write `at:space/{authority}/{spaceType}/{skey}`, the only form space hosts accept since the spaces alpha's 2026-11-24 release and in production. Offers published before then carry the earlier `at://{authority}/space/{spaceType}/{skey}`; a client MUST read it as the same space and MUST send only the current form to a host, which refuses the earlier one and names the space in tokens and credentials exactly as it writes it. A creator republishing the offer replaces the earlier form.
- **`gatedSpaces[].tiers` is a resolved list, not a rule.** An issuer whose tiers form a ladder (each dearer tier including everything below it) MUST publish the tier that opens the space *and every tier above it*, rather than the floor alone. An app then decides access by plain membership and never has to know the issuer's pricing model. Ours does exactly this: the creator names one minimum tier and the record carries what it resolves to.
- **Model spaces by the kind of content they hold, not by audience.** One `subscribers` space holding everything makes the audience part of the container, duplicating what the policy already says and freezing it: re-gating later means moving records and breaking their URIs. Separate spaces per modality also keep OAuth space scopes meaningful — a client granted `space:<type>` gets that content and not the rest. All of a creator's spaces SHOULD be gated by the same issuer; `gatedSpaces[].tiers` is what varies between them.
- **Tier `id`s are append-only in spirit:** never reuse an id for a materially different offering; retire and add instead. Credentials reference tier ids, and id reuse would silently change what an outstanding credential means.
- **Withdraw by archiving, never by deleting.** A tier or price is removed from sale with `archived`, and retained. Deleting a tier makes every outstanding credential referencing its id uninterpretable; deleting a price silently repriceable. Apps MUST NOT offer an archived tier or price for new purchases, and MUST continue to honour entitlements that reference an archived tier.
- **A tier carries several prices, one per currency and period.** This is what makes a price replaceable without breaking existing subscribers: publish the new price, archive the old, and supporters on the old `lookupKey` keep it. A tier with no unarchived price is not purchasable and SHOULD be hidden rather than shown as unavailable.
- **`kind` tells an app which interface to build** before it knows anything else about the tier — a recurring membership, a one-off tip, a digital good, a physical good the creator must fulfil. Absent means `membership`. An app that cannot fulfil a kind (no shipping flow for `physical`) SHOULD hide that tier rather than sell something it cannot complete. A thing sold once is better published as a product (§2.4): it gets its own record, price and key, and a catalogue does not fit in a list of twenty tiers.
- **`benefits` is for rendering, never for authorization.** It exists so any app can show a consistent summary without parsing prose. Access is decided by the issuer and the space policy; a benefit label grants nothing.

### 2.1 Renderability — deciding whether an app should offer this at all

An entitlement says *"this account may open that door."* It says nothing about whether the app holding the key can display what is behind it. A photo client selling access to a space of long-form documents produces a supporter who paid for content that client cannot show. The offer record therefore carries the missing half.

**The mechanism is content-type negotiation by lexicon id** — an `Accept` header, for records.

1. The creator declares, per gated space, the record types it contains: `gatedSpaces[].contentTypes`.
2. The app declares the types it can render. Where an issuer knows the app (its `client_id`), the declaration is registered with the issuer; otherwise the app supplies it at query time. Either way it is the app's own statement about itself.
3. **Coverage** = |declared ∩ renderable| / |declared|, computed per space.

Normative:

- An app **SHOULD NOT** present a gated space for purchase at coverage 0. There is nothing it can show.
- At coverage below 1 the app **MUST** disclose it at checkout — what it can show, and what it cannot. It **MAY** name apps that cover the remainder. Partial coverage is a normal and healthy state in an interoperable network; concealing it sells a supporter something they cannot fully use in the app they are standing in.
- `contentTypes` is **advisory and creator-declared.** An app MUST tolerate encountering an unlisted record type in a space it has access to, and MUST NOT treat the list as an access rule. Access is decided by the space policy and the issuer, never by this list.
- An empty or absent `contentTypes` means *unknown*, not *empty*. Apps SHOULD treat it as coverage 1 (offer it) rather than 0, so that omitting the field degrades to today's behaviour.

The disclosure requirement is not only consumer protection. The pointer to *where else this can be read* is the first honest cross-app discovery surface in the design, and it is what the distribution share below pays for.

### 2.2 The distribution share

`appShare` declares **what an app earns from payments to this creator** — the pot set aside for the apps that originated and delivered a sale. It says nothing about *whose money it is*, and deliberately so: that is the issuer's commercial model, not a protocol fact, and two issuers can be interoperable while funding it differently.

**Who funds it is out of scope, but disclosure is not.** An issuer MAY carve the share out of its own take, in which case the creator's price does not move with it and every integrating app earns something by default. An issuer MAY instead have the creator fund it on top, in which case the share **MUST** appear in the all-in cost the creator is shown — a creator paying an issuer 5% and apps 4% pays 9% and must see 9%. What is forbidden either way is presenting a cost the creator bears as though it were free.

**It splits by what the app actually did.**

| Component | Pays for | Rate that applies | Duration |
|---|---|---|---|
| **Origination** | Converting the subscription — a completed past act | The rate in force **at conversion**, fixed for that subscription | `originationWindowMonths`, bounded |
| **Delivery** | Putting the content in front of the supporter, metered over the period | The rate **currently** in force, subject to notice | While the app keeps delivering |

Origination is deliberately **bounded rather than perpetual**. It caps the exposure at `rate × window` at the moment the rate is set, and — because entitlements are portable by design — it stops an app being paid indefinitely for a conversion long after some other app took over serving the content.

Delivery is deliberately **repriceable**, because it pays for an ongoing service the app can equally stop providing. Where the rate can change, an increase MAY take effect at once and **a reduction MUST carry a notice period**, published by the issuer, during which `previousRate` still governs delivery and `effectiveFrom` states when the cut lands. Without that rule an app can build an audience around a creator who is then repriced from under it, and no developer would build on this at all. An issuer whose rate is instance-wide and does not vary per creator simply omits both fields.

**Whatever the rate expresses, it is a posted price and never an auction.** Issuers that let creators set their own MUST publish a permitted band and reject rates outside it. Apps MAY filter by a minimum acceptable rate, but such a filter is a client-side convenience with no protocol meaning: it is not a bid, it does not clear, and no party is matched by the issuer. Two reasons:

- Carrying a creator costs an app almost nothing, so there is no scarce resource on the app side for a price to ration. What is scarce is **placement**, which this rate does not buy and MUST NOT be represented as buying.
- A rate that buys ranking is paid placement, which carries disclosure obligations to both users and business users in several jurisdictions. Apps that let this rate influence ranking **MUST** disclose that they do.

Issuers SHOULD publish a rate rather than leaving the field absent: an app deciding whether to integrate needs to see the number, and where creators can move it the default is what the ecosystem's rate will actually be.

### 2.3 The permission an app asks for on a supporter's behalf

Reading a space is an OAuth grant on the reader's own account: the reader's server mints the delegation token that a space host trades for a space credential only if the session may read that space. A grant over every space type under every authority (`space:*?authority=*`) is a grant over every space on the network, and a consent screen presents it as exactly that.

- **An app that reads gated content natively SHOULD ask for `include:network.eurosky.payments.authSupporter`**, a permission set ([`network.eurosky.payments.authSupporter`](lexicons/network.eurosky.payments.authSupporter.json)) that reads spaces of the types it lists, under any authority, lets the app ask issuers about the supporter (below), and does nothing else. The grant only lets the app ask: whether a reader gets in is the space policy's answer (§10). A consent screen shows a permission set as one description of what it is for, where the same access as bare scopes is shown as broad access to other people's spaces.
- **The set lists the space types an issuer creates:** `network.eurosky.payments.` `posts`, `photos`, `video`, `audio`, `writing` and `files`, one per kind of content (§2), and `subscribers`, the single space per creator from before spaces were split by kind. A creator may also gate a space of any other type; it sells and gates the same, but the set does not reach it, and an app that reads one natively asks for its type by name.
- **Each permission names the `network.eurosky.payments.gatedPost` collection.** A read does not depend on it. A grant naming a space type and no collection makes the server resolve that type's declaration, and fails the sign-in when it cannot; naming one keeps the set free of that dependency.
- **The set also lets the app ask an issuer about the supporter.** §5.0's proof is a token the supporter's own server signs, and a server issuing granular permissions signs one only for a session granted that method (`rpc`) at that audience. The set grants `getCredentials` and `checkEntitlement` (§5.1, §5.2 (a)) at any audience, because the issuers a supporter pays through are whichever ones creators name in `authorizedIssuers`. It grants no method an issuer defines for itself. A session holding `transition:generic` can make these calls already.
- **A creator's app needs nothing beyond the creator's own spaces.** Writing gated records and reading how each space gates is `space:*?action=read_self` and `space:*?collection=<nsid>&action=create`, under the default `self` authority; creating a space or repointing its policy adds `manage=create&manage=update`. The type stays `*` because a creator may gate a space of any type. A listing of the creator's spaces SHOULD name the creator in `spaceDid`: unfiltered, `com.atproto.space.listSpaces` also covers other accounts' spaces and needs a grant over every authority.
- **Where the set cannot be granted, the app asks again without it.** A server that cannot resolve the set, and one older than permission sets, refuses the request as `invalid_scope`; a server without spaces drops the space grants and issues the rest. The token response's `scope` says what was granted. An app SHOULD fall back to reading through whatever the issuer offers in place of native reads, and SHOULD ask again once the server can grant it, since a session never gains a permission it was not issued with. That includes a set that has grown: a session keeps the permissions the set had when it was granted.

### 2.4 Products: one record per thing sold once

A creator who sells things once — a city tour, a course, an archive, a ticket — may sell hundreds of them. Each is its own record, `network.eurosky.payments.product` ([lexicon](lexicons/network.eurosky.payments.product.json)), in the creator's repo beside the offer. One list inside the offer would put the whole catalogue in one record: every app reading one price would fetch all of them, every price change would rewrite the record, and the list's cap would end the catalogue. Separate records are listed a page at a time (`com.atproto.repo.listRecords`, up to 100 per call), change one at a time on the firehose, and can each be read on their own.

- **A product that opens one of the creator's own spaces is keyed by that space.** A product whose `spaces` holds exactly one space, whose authority is the repo the product is in, MUST use the record key `{spaceType}:{skey}` of that space: the space `at:space/did:plc:abc/com.example.tour/3kf2a7xqzlk2c` is sold at `at://did:plc:abc/network.eurosky.payments.product/com.example.tour:3kf2a7xqzlk2c`. A space key is a record key and a space type is an NSID, which holds no colon, so the record key is always valid and splits back at its first colon. A client holding only a space's address finds what it costs with one `getRecord`, however large the catalogue, and asks no issuer (§8). Every other product — a bundle of several spaces, a ticket, a physical good — uses a TID key. A space is sold under its own key by at most one product; a bundle that also opens it is a separate product. A space whose type and key together run past 511 characters cannot be keyed this way and is not sold as a product.
- **Writing the record puts the product on sale; nothing is registered with the issuer.** Whoever may write the creator's repo may write one: the creator, or an app they granted it. The record names its `issuer`, which MUST be one of the creator's `authorizedIssuers`: the offer stays the single root of trust, so a creator drops a rogue issuer for every product with one edit rather than one per product.
- **The record is what the issuer sells, and its checkout reads it.** An issuer selling a product MUST read the record from the creator's repo at checkout, MUST charge one of its live prices as read then, MUST show that price before charging, and MUST keep the version bought (the record's CID). An app's display may be stale; the checkout may not. This is §2's rule that the checkout is the billing truth, with the record as its input.
- **The issuer decides whether it sells.** An issuer MUST refuse a product that names another issuer, whose creator's offer does not list it, that is archived, that names a space of another account, or that is not under the record key this section requires. It MAY refuse for its own reasons — a creator who has not signed up or accepted its terms, a price outside its band, a kind it cannot fulfil — and SHOULD tell the app that sent the buyer why.
- **A product's prices are one-off.** `period` is absent or `once`, and an app MUST NOT sell a product price with any other period. A product carries at most one live price per currency; a price is replaced as a tier's is (§2): publish the new one, archive the old.
- **A purchase opens the product's spaces for good.** Each space a product opens SHOULD be governed by a `managedspace` policy naming the product's issuer (§10). The issuer answers `checkAccess` with `read: true` for a reader who bought a product whose version at purchase named the space, until a refund or chargeback reverses the purchase. **It opens only the creator's own spaces.** A `managedspace` policy names an issuer, not a creator, so an issuer answering from any product that names a space would let one of its creators sell another's. The issuer MUST answer from a purchase only for a space whose authority is the account whose repo holds the product, which is why its checkout refuses a product naming any other space (above). Later edits to the record take nothing from earlier buyers; edits to the content inside the space reach them, because they read the space itself. A space may also be listed in `gatedSpaces` and opened by a tier: either opens it.
- **Withdraw by archiving, never by deleting.** `archived` stops new sales; buyers keep what they bought, and apps can still show what it was. Deleting a product leaves its buyers' access intact, since that lives with the issuer, but leaves nothing to name it by. A product's key is never reused for a different product, because credentials name products by key (§3.1).
- **Stock and availability are not in the record.** They change with every sale, which the creator's repo cannot follow; an issuer reports them through its own interface.
- **Renderability (§2.1) applies per product:** `contentTypes` declares what the product's spaces hold, under the same rules as `gatedSpaces[].contentTypes`.

## 3. The entitlement credential ("membership card")

A compact JWS. **Never written to any repo.** Held in the supporter's client (secure storage), obtained and renewed via `getCredentials`.

### 3.1 Format

Header:

```json
{ "typ": "ent+jwt", "alg": "ES256K", "kid": "did:web:pay.example.com#payments_attest" }
```

- `alg`: ES256K (secp256k1) or ES256 (p256), matching atproto's cryptography conventions (low-S, compact signatures, base64url).
- `kid`: DID + fragment of the issuer verification method used.

Claims:

| Claim | Required | Content |
|---|---|---|
| `iss` | yes | Issuer DID. MUST match the DID portion of `kid`. |
| `sub` | yes | Supporter DID. |
| `ctx` | yes | Object: `{"creator": "did:...", "tier": "gold"}` for a membership, or `{"creator": "did:...", "product": "com.example.tour:3kf2a7xqzlk2c"}` for a product (§2.4), the product's record key. Exactly one of `tier` and `product`. v2 MAY add `space` (§10). |
| `iat` | yes | Issued-at (Unix seconds). |
| `exp` | yes | Expiry. MUST be ≤ `iat` + 7 days AND ≤ end of the currently paid period, whichever is sooner. A product has no paid period, so its cards are capped at seven days alone. |
| `jti` | yes | Unique token id (audit/duplicate detection). |

Deliberate exclusions: **no `aud`** (the credential is presented to arbitrary apps — see the binding rule in §6 for why this is safe), and **no amounts, invoice data, or processor references** (data minimization; the ledger stays with the issuer).

### 3.2 Signing keys

The issuer's DID document MUST contain the verification method referenced by `kid`. A dedicated key (fragment RECOMMENDED: `#payments_attest`) SHOULD be used rather than the repo signing key, so key rotation and compromise handling are independent of the issuer's other operations.

### 3.3 Validity, renewal, revocation

**Short validity + silent renewal IS the revocation mechanism.** There are no revocation lists.

- Issuers MUST cap `exp` per §3.1. Seven days bounds the maximum lifetime of a stale entitlement after cancellation or chargeback.
- Clients SHOULD call `getCredentials` when any held credential is within 24 hours of expiry, and on session resume after ≥24h offline.
- On lapse (cancellation, chargeback, failed payment), the issuer simply stops including the credential in `getCredentials` responses. Outstanding tokens age out.
- **A product is owned for good, and its cards still expire.** The issuer reissues them for as long as the purchase stands and stops on a refund or chargeback. An issuer MUST NOT express ownership as a card without `exp`: nothing could take it back.
- Services needing tighter-than-7-day accuracy (e.g. high-value gating) SHOULD use `checkEntitlement` instead of accepting presented credentials.

## 4. The badge record and voucher

`network.eurosky.payments.badge` in the supporter's repo. Normative points:

- **Opt-in only.** Issuers and apps MUST NOT create a badge as a side effect of payment. Creation requires an explicit, separate user action ("show my support publicly").
- **Separable.** Deleting a badge MUST NOT affect the entitlement. Apps MUST NOT require a badge for any gating decision.
- **Content-minimal.** No amounts, tier ids, purchase details, or payment references — `tierName` is a display string only.
- **Voucher** (optional field): a compact JWS, header `typ: "entvch+jwt"` (alg/kid as §3.1), claims `iss` (issuer DID), `sub` (supporter DID), `crt` (creator DID), `tn` (tierName, optional), `iat`. Issued only at the supporter's explicit request. No `exp`: a voucher attests the relationship existed at `iat` ("verified supporter since…"), not that it persists. Apps verify: signature against issuer DID document, issuer ∈ subject's current `authorizedIssuers`, `sub` = repo owner, `crt` = badge `subject`. A badge without a voucher MUST be displayed as self-asserted (or undecorated), never as verified.

## 5. Query API and standing

Both methods authenticate the **caller's DID**. What they then do with it differs: `getCredentials` serves nobody but its caller, while `checkEntitlement` answers a question about somebody else and therefore needs the standing rule in §5.2.

### 5.0 Proving the caller's DID

An issuer MUST accept **atproto inter-service auth**: a short-lived JWT signed with the caller's repo signing key, `aud` addressed to the issuer, `lxm` bound to the method being called, verified against the caller's own DID document. A client on an atproto OAuth session gets the token from its own server (`com.atproto.server.getServiceAuth`); a server issuing granular permissions signs it only if the session was granted that method at that audience, which §2.3's permission set grants for both methods here. No prior relationship between issuer and caller is needed, which is what makes it the interoperable floor — a client can always reach an issuer it has never met. It is the same mechanism §5.2 (b) requires of services, and the same one a space authority uses on the managing-app socket (§10).

An issuer MAY additionally accept **an OAuth session of its own issuing**. It names that session's scopes itself; this specification does not. A caller MAY use either where both are offered.

**Inter-service auth is preferred, and for the subject's own half of §5.2 it is the point.** The proof is minted by the subject's *own* server, so an app that already holds the user's atproto session can ask on their behalf with nothing obtained from the issuer: no client registration, no per-app grant at a payment service, nothing to re-consent when the user adds a fourth client. An issuer whose only proof of a subject is an OAuth session has made itself a second identity provider for accounts that already have one.

Issuers MUST bind inter-service tokens to the method: a token whose `lxm` names some other method is not standing for this one. An issuer MAY additionally accept a broader `lxm` of its own for a **subject asking about themselves**, since that caller has standing whatever it was minted for; it MUST NOT extend that latitude to §5.2 (b).

### 5.1 `getCredentials`

Caller: the supporter. Returns freshly minted credentials (§3.3) for the **authenticated caller's own** entitlements, optionally filtered by creator: memberships in `credentials`, all of them on every call, and products in `productCredentials`, a page at a time (`limit`, `cursor`), because a buyer may own hundreds. An issuer MUST NOT return a credential whose `sub` is any account other than the caller, and MUST NOT make this method callable by any other party.

### 5.2 `checkEntitlement`

With `product`, the question is whether the subject owns that product, and it goes to the issuer the product names.

Caller must have **standing**:

- **(a) The subject themselves** — proven per §5.0; or
- **(b) A creator-designated service** — atproto inter-service auth JWT with `lxm = network.eurosky.payments.checkEntitlement`, whose `iss` DID appears in the creator's current offer record `authorizedServices`.

All other callers MUST receive the uniform `NoStanding` error, regardless of whether the subject exists, the creator exists, or any entitlement exists — an unauthenticated caller, an unverifiable token, a service the creator never listed and a creator that was never here MUST be indistinguishable. Response timing SHOULD be uniform across those cases. Issuers SHOULD rate-limit per caller. **Rationale:** without the standing rule, the query endpoint would rebuild — as an API — the public surveillance dataset this design removes from the repos.

## 6. Verification algorithm (presented credentials)

An app or service receiving a presented credential MUST:

1. Parse the compact JWS; check `typ = "ent+jwt"` and a supported `alg`.
2. Check `iat`/`exp` against current time with ≤ 5 minutes clock-skew tolerance.
3. Resolve the `iss` DID document; locate the verification method named by `kid`; verify the signature. On signature failure, re-resolve the DID document once (key may have rotated) before rejecting.
4. Fetch `at://{ctx.creator}/network.eurosky.payments.offer/self`; confirm `iss` ∈ `authorizedIssuers`. (Cacheable, §7.)
5. **Bind the subject:** confirm the party the credential is being honored FOR is `sub`. A credential is a *statement about* `sub`, not an authenticator of the presenter. Concretely: a client app honors it only for its logged-in account = `sub`; a feed generator honors it only when the request's authenticated requester DID = `sub`. Skipping this step lets anyone replay Anna's card and MUST be treated as a broken implementation.
6. Grant per `ctx.tier` (mapped through the creator's offer), or per `ctx.product` (the creator's product record under that key, whose `issuer` MUST be `iss`).

## 7. Caching

- Issuer DID documents: cache ≤ 24h; invalidate on signature failure (§6.3).
- Offer records: cache ≤ 24h. If a cached offer would cause rejection (issuer not listed), re-fetch once before rejecting — the creator may have just added the issuer.
- Product records: cache ≤ 24h, for display and for verifying cards. If a cached product would cause rejection (§6 step 6: none under the key, or naming another issuer), re-fetch once before rejecting, as for offers. An issuer's checkout never uses a cached copy (§2.4).
- `checkEntitlement` responses: cache ≤ 5 minutes, keyed per (subject, creator, tier).

## 8. Privacy considerations

- **Default privacy:** paying publishes nothing. The only protocol-visible artifacts of a payment are (optionally) the badge — an explicit user choice — and nothing else. The who-pays-whom graph exists solely in issuer ledgers, which are private, regulated databases that must exist regardless (AML, accounting, chargebacks).
- **Consent by use:** presenting a credential to an app reveals the relationship to that app. That is inherent and proportionate — the supporter is claiming a perk there.
- **Looking up a price tells no issuer who looked.** Products and offers are read from the creator's own repo, so an app learns what a space costs, or what a creator sells, without asking the issuer about anyone.
- **The standing rule (§5.2) is a privacy control**, not an availability optimization. Implementations MUST NOT add "public read" modes.
- **GDPR mapping:** badge = consent-based publication, revocable by deletion (Art. 7(3)); credentials expire within days and live client-side; issuer ledger retention runs under its own lawful basis (AML/commercial law), independent of protocol artifacts. Amounts never enter the protocol (data minimization, Art. 5(1)(c)).
- **Attribution is carried by the buyer, never observed by the issuer.** Paying apps for origination and delivery (§2.2) requires knowing which app to credit — and the obvious implementation, logging which app showed what to whom, would build exactly the behavioural surveillance the rest of this design removes. Instead: the credit travels with the supporter and is presented once, at checkout or at an access check. An issuer records *"this subscription is credited to app A"* and **MUST NOT** record, derive, or retain *"supporter S was shown content C in app A."* Delivery is metered from access checks the app already has to make, counted per (supporter, creator, day), never as a view log.
- **A referral is an attestation, not a proof, and that is acceptable here only because the pot is bounded.** An app can attest a referral for a supporter it never showed anything to. Since the share is a fixed proportion of one subscription's revenue, a false claim cannot create money — only shift it between claimants — so the failure mode is misallocation within a bounded pot rather than theft. Implementations MUST keep the pot per-subscription for this reason; a global pool would turn a bounded fairness problem into an unbounded fraud one.

## 9. Security considerations

- **Replay/mis-binding:** prevented by §6.5. The absence of `aud` is safe only because of that rule; implementers MUST NOT treat possession as authentication.
- **Issuer compromise:** creator edits `authorizedIssuers` → network-wide distrust at cache speed (≤ 24h worst case, immediate for re-fetching verifiers). Issuers SHOULD additionally rotate `#payments_attest` on compromise.
- **Malicious/lying issuer:** an issuer can only lie about entitlements *for creators that listed it*. It cannot mint valid credentials for any other creator (§6.4 fails). The blast radius of a rogue issuer is its own customers — who chose it and can leave.
- **Offer-record tampering:** the offer lives in the creator's repo under their repo signing key, with ordinary atproto authenticity guarantees. So do product records.
- **Apps that write products:** an app a creator lets write their repo can reprice or withdraw their products. That is the creator's grant to give, as with any record an app writes for them; a buyer is still never charged a price the checkout did not show (§2.4), and an issuer MAY bound the prices it accepts.
- **Token theft:** a stolen credential is honored nowhere without also controlling the subject's session (§6.5); worst case it leaks the fact of one relationship — the same fact any app it was presented to already learned — and dies within 7 days.

## 10. Future work (non-normative)

- **Space contexts (ATProto Spaces — alpha from 2026-08, in production since 2026-12-01).** The shipped shape (proposal 0016): a space is identified by `at:space/{spaceDid}/{spaceType}/{skey}` and a record in it by that address followed by `/{repo}/{collection}/{rkey}` (since the alpha's 2026-11-24 release, which production shipped with; `at://{spaceDid}/space/{spaceType}/{skey}` before it, which hosts now refuse, and the `ats://` scheme from the diary posts before that), read access is gated by space credentials minted by the space authority — since the alpha's 2026-10-01 release bound to a P-256 key the client names (`cnf.kid`) and presented with an HTTP message signature (RFC 9421) instead of DPoP, valid 600 seconds by default and an hour at most, since 2026-10-22 requested with the delegation token in the request body and presented as `Atproto-Space-Credential`, and since 2026-11-12 requested at `com.atproto.space.authorizeSpaceSync`, naming the key as `credentialKey` — and, since 2026-10-29, each space is governed by one `policy`, an open union whose `$type` picks one of three baseline policies (`com.atproto.personalspace.policy`, `com.atproto.memberspace.policy`, `com.atproto.managedspace.policy`), set with `com.atproto.space.createSpace` and replaced wholesale with `com.atproto.space.updateSpace`. Planned extensions here:
  - `ctx` gains an optional `space` member carrying the space URI a tier unlocks. (Not yet added to the v0.1 lexicons — 0016 is explicitly subject to change.) The offer side of this landed the other way round, in §2: spaces name their tiers (`gatedSpaces[].tiers`) rather than tiers naming their spaces. A space is the thing with an identity, a name and a description, and it may be opened by several tiers; the tier-side `grants` array would have repeated the space URI once per tier with nowhere to put the name.
  - **The direct integration point already exists: the `managedspace` policy.** A creator governs their subscriber space with `com.atproto.managedspace.policy` and `managingApp` = the issuer's service identifier; at every credential mint, the space authority calls `com.atproto.managedspace.checkAccess` on the issuer, naming the account as `repo`, and the issuer answers `read` from its ledger. The 0016 proposal names paid subscriptions as one of the two things this policy exists for (the other is follower-gating). This makes the issuer's entitlement check the space's access decision in real time — no member-list synchronization, and accurate on lapse/chargeback at the next credential mint: a reader already holding a space credential keeps it for its lifetime, 600 seconds by default — still far tighter than the ≤7-day card window. Alternative wiring: a `memberspace` policy with the issuer holding a `manage=update` grant to call `com.atproto.memberspace.putMembers`/`removeMembers` on payment events — survives issuer downtime at the cost of lag. Which is canonical is an open question (§11).
  - **A managed space asks the issuer about reading and writing at once, and only reading is a payments question.** A `managedspace` policy defers every user decision to the managing app — whose writes the authority stores and forwards as well as who may read — and `checkAccess` answers both, `{read, write}`, in one call; the host uses whichever it needs and does not say which (`clientId` is sent only when the request presented a client attestation, so never for a write). A subscription buys entry to a creator's space, never the right to put records in it, so an issuer answering `checkAccess` **MUST** answer `write: false` unless the creator has separately asked for a space their supporters write in. The creator needs no answer from the issuer: the host authorizes the space authority under every policy, without consulting anyone. That answer is the only thing keeping supporters out of a gated space's write side — the policy has no separate write half to shut — so an issuer that answers `write` from the subscription ledger silently grants every paying supporter a writer's seat. A check that names no `repo` comes from a credential asked for without a delegation token, a request to read anonymously; an issuer **MUST** answer it `read: false` unless the creator means the space to be publicly readable.
- **Non-subscription shapes:** one-off purchases are products (§2.4). Still open: variants of one product (a price per person and another per group) that a space lookup finds together, and tips with no entitlement at all (pure ledger events — nothing protocol-visible unless the supporter opts into a badge).

## 11. Interop and open questions (for reconciliation with attested.network)

1. **Record-shape reconciliation — mapped 2026-09-04** against the seven lexicons published at `at://did:plc:cq3w3bw7awp2rkeswfdzoubb/com.atproto.lexicon.schema/network.attested.payment.*` (dated 2026-04-13). The two designs decompose the same problem differently rather than conflicting:

   | Concern | `network.attested.payment.*` | Here | Reconcilable? |
   |---|---|---|---|
   | Which issuers a creator trusts | Ordered broker DID list in the creator's **DID document**, each with an `#AttestedNetwork` service entry | `offer/self` → `authorizedIssuers` (a repo record) | **Yes, and ours is the cheaper edit.** Same semantics, different home; a repo write beats a DID-document operation for a revocation path that must be fast. An issuer MAY publish both |
   | What is on sale, at what price | **Out of scope** by their own Scope section | The offer record (tiers, prices, `kind`, `benefits`, `gatedSpaces`) | **No conflict** — this fills a hole they marked deliberately |
   | The payment fact | `oneTime` / `recurring` / `scheduled` record in the **payer's repo**, `signatures[]` → `strongRef` to proof records | Not on protocol at all; the ledger stays with the issuer | **No.** This is the one structural incompatibility (§8). We cannot be fully attested-compliant by construction |
   | Attestation by a third party | `payment.proof` in the attestor's repo: `cid` + optional free-string `status` | Entitlement credential (§3), private, never in a repo | Different mechanism, same job |
   | Public claim of support | The payment record itself, carrying payer, recipient, amount and currency | `badge` + `voucher` (§4): creator DID and a display tier name, no amounts | **Yes, one-way.** An attested payment record can be reduced to a badge; a badge cannot be expanded back into one, by design |
   | Revocation | Broker deletes or updates its `proof` record | Credential expiry ≤7 days + issuer stops reissuing (§3.3) | Both are "absence is revocation" |
   | Subscription expiry | **Absent from the schema.** `recurring` has no end-date field; `proof` schemas only `cid` and `status` | `exp` ≤ min(iat+7d, end of paid period), normative | Ours is strictly more specified |
   | Third-party queries | `payment.lookup` takes required `payer` + `recipient` DIDs and **declares no auth** | `checkEntitlement` behind the standing rule (§5.2) | **No.** An unauthenticated `lookup` is the surveillance API §5.2 exists to prevent |

   **Their documentation and their published schemas have drifted**, in at least six places: `initiate` takes `{product}` in the schema and `{recipient, payer, product}` in the docs; `status` returns `ref`, documented as `paymentRef`; the lookup example uses `recipient`/`interval` where the records define `subject`/`unit`; two paths cite a `network.attested.payment` collection that does not exist; `signatures[]` is documented as inline-or-`strongRef` but schemas `strongRef` only; and `lookup`'s output is a union of the three record types, so it cannot carry the `uri`/`cid` its own example shows. Neither `validUntil` (offered in the forum as the subscription-expiry answer) nor `uses` (the punch-card counter in their own scenario) exists in `payment.proof`.

   **One structural observation worth offering them.** Because `signatures[]` holds *strong* references, any update to an attestor's proof forces a rewrite of the payment record in the **payer's** repo to re-point the ref — their consumables scenario states this. So a punch-card decrement is a payer-repo write, and inter-service auth cannot write to a user's PDS today. A weak reference (URI without CID) would decouple attestor updates from the payer's repo entirely, at the cost of version pinning. This partially undercuts the independence the three-repo model is meant to buy, and it is the same class of problem Nick raised against the shared-record strawman, in a weaker form.

   **`lookup` is the primary verification path, not a convenience.** Every scenario in their documentation gates content by calling it. A standing rule is therefore not free for them — but it is cheaper than it looks, because their App Developers page already documents local CID verification from the payer's repo. A lock removes *discovery* of payments a caller was not told about; it does not remove verification.

   Remaining question: adopt their vocabulary (**broker**, **payment servicer**, **recipient**, **supporter**) in place of ours (**issuer**, **creator**, **supporter**)? Theirs is inconsistent within their own documents — a critique already raised in the forum — but it has priority, and conceding vocabulary is cheap where we are not conceding structure.
2. Final namespace and steward (Eurosky offered as neutral home) — blocks nothing in this draft.
3. Payments OAuth scopes — **settled 2026-12-03.** An app needs no grant at an issuer. One permission set (§2.3) lets it read gated spaces and lets the supporter's own server sign §5.0's token for both query methods. An issuer that also runs an OAuth server of its own (§5.0) names that server's scopes itself.
4. Voucher semantics: is "verified at issue time, no expiry" acceptable to Graze's badge UX, or do they want renewable vouchers?
5. `checkEntitlement` standing (b): is offer-record `authorizedServices` enough, or is a delegation chain (creator → service → sub-service) needed for real deployments?
6. Should the entitlement credential be key-bound like 0016's space credentials — since 2026-10-01 a P-256 key the client names (`cnf.kid`), proven on every request by an HTTP message signature (RFC 9421), which replaced DPoP (`cnf.jkt`) there — instead of or in addition to the subject-binding rule (§6.5)? DPoP binding makes cards per-app (each app obtains its own via `getCredentials` with its own key) — stronger against replay, still DID-portable through re-issuance, at the cost of client complexity.
7. Issuer-handoff mechanics to standardize: departing-issuer obligations (answer window for paid periods), successor card-honoring grace windows, and whether a member-list snapshot on switch should be specified for `memberspace`-governed spaces.
8. Gated-space wiring: is `managedspace`/`checkAccess` (real-time, issuer-availability-dependent) or `memberspace` + issuer `manage` grants (laggy, availability-independent) the canonical policy for a gated space? And should the space authority be the creator's DID or a dedicated DID (0016 supports both; a dedicated DID makes the subscriber space transferable independent of the creator's account)? Since 2026-10-22 a dedicated authority has to be an ordinary account: its `#atproto_pds` endpoint is the space host and its `#atproto` key signs the credentials — DID documents no longer carry `#atproto_space` or `#atproto_space_host`. A dedicated authority also has to publish the offer, or a pointer to it, for the `SpaceNotFound` fallback in §2 to find it.

   **The middle we ask 0016 for.** A host issues no credential while it cannot reach the managing app — it reports an upstream failure rather than a refusal, so registrations survive, but no reader gets in — so under `managedspace` an issuer outage locks out every paying reader within one credential lifetime. The credential is already a ten-minute cache of the issuer's answer, so a host-side cache helps only if it outlives the credential, and a plain cache that long delays every lapse by as long. What we ask for is narrower: a `managedspace` policy setting that lets the host reuse the managing app's last `yes` for a user **only while the managing app cannot be reached**, for a bounded window the policy states. Lapses still take effect at the next credential mint, and a short issuer outage stops costing the creator their readers.
9. Distribution share, still open: how an app's renderable-type declaration is authenticated (registered with the issuer, published in the app's own repo, or asserted per query — the first is what we implement, the second is the interoperable version); whether the referral attestation should be specified here or left to issuers; and whether `originationWindowMonths` and the reduction notice period belong in the spec as defaults or stay issuer policy. Our current position is issuer policy with published values, because they are commercial terms rather than protocol facts.
10. Issuer discovery from the supporter side: an app resolves *creator → issuers* from the offer record, but nothing defines how it learns *which of those issuers the supporter actually holds an account with*. Absent a rule, a client walks the creator's `authorizedIssuers` and attempts `getCredentials` at each — correct and leak-free (§5.1 serves nobody but its caller, and an issuer where she has no entitlement returns an empty list). It needs no grant at any issuer, since §5.0's token comes from her own server, but it costs one round-trip per issuer. Options: leave it to clients; a client-local registry of issuers the user has subscribed through (probably sufficient in practice); or a supporter-side hint record — which reintroduces a public who-pays-whom signal and should be rejected on §8 grounds.
