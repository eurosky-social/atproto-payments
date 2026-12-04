# @atproto-payments/mock-issuer

A fake payment issuer for demos and integration tests. It has everything a real issuer has **except money**: a ledger you flip by hand (settle / lapse / chargeback for memberships, buy / refund / chargeback for products), credential minting via [attest-core](../attest-core/), the `checkEntitlement` query with the spec's standing rules, and the `com.atproto.managedspace.checkAccess` socket so it can serve as a **managing app for an ATProto Space** (the Spaces-alpha pilot, PLAN 2.7).

The admin surface is unauthenticated by design and the server binds to `127.0.0.1` — this is a demo tool, never expose it.

```
npm start          # builds and listens on http://127.0.0.1:4025
```

## Walkthrough: the whole story in curl

```bash
BASE=http://127.0.0.1:4025
ANNA=did:plc:aaaaaaaaaaaaaaaaaaaaaaaa   # supporter
BEN=did:plc:bbbbbbbbbbbbbbbbbbbbbbbb    # creator

# Who is the issuer? (DID, kid, and the did:key verifiers resolve the kid to)
curl -s $BASE/admin/identity

# Anna "logs in" (stand-in for OAuth) → bearer token
TOKEN=$(curl -s -X POST $BASE/admin/sessions -d "{\"did\":\"$ANNA\"}" | jq -r .token)

# 1. Anna pays: the ledger flips to active (this is the ONLY record of money)
curl -s -X POST $BASE/admin/entitlements \
  -d "{\"subject\":\"$ANNA\",\"creator\":\"$BEN\",\"tier\":\"gold\"}"

# 2. Anna's app fetches her membership card (silently renewable, exp ≤ 7d)
curl -s -H "Authorization: Bearer $TOKEN" \
  "$BASE/xrpc/network.eurosky.payments.getCredentials" | jq

# 3. Anna (or a creator-authorized service) checks the entitlement
curl -s -H "Authorization: Bearer $TOKEN" \
  "$BASE/xrpc/network.eurosky.payments.checkEntitlement?subject=$ANNA&creator=$BEN" | jq

# 4. A stranger asking the same question gets a uniform NoStanding —
#    the endpoint is not an oracle for who subscribes to whom
curl -s "$BASE/xrpc/network.eurosky.payments.checkEntitlement?subject=$ANNA&creator=$BEN" \
  -H "Authorization: Bearer not-a-real-token" | jq

# 5. Spaces: gate Ben's subscriber space on the ledger
curl -s -X POST $BASE/admin/spaces \
  -d "{\"space\":\"at:space/$BEN/network.eurosky.payments.subscribers/self\",\"creator\":\"$BEN\"}"
#    (the space authority then calls GET /xrpc/com.atproto.managedspace.checkAccess
#     with inter-service auth; see tests/server.test.ts for the exact shape)

# 6. Chargeback → everything shuts off: cards stop renewing, checks flip,
#    the space door closes. No revocation lists anywhere.
curl -s -X POST $BASE/admin/chargeback -d "{\"subject\":\"$ANNA\",\"creator\":\"$BEN\"}"
curl -s -H "Authorization: Bearer $TOKEN" \
  "$BASE/xrpc/network.eurosky.payments.getCredentials" | jq   # → { "credentials": [], "productCredentials": [] }
```

## Walkthrough: a product, sold once (SPEC §2.4)

```bash
# Ben's offer names this issuer — the offer stays the root of trust for products too
ISSUER=$(curl -s $BASE/admin/identity | jq -r .did)
curl -s -X POST $BASE/admin/offers -d "{\"creator\":\"$BEN\",\"authorizedIssuers\":[\"$ISSUER\"]}"

# 1. Anna buys Ben's tour. A real checkout reads the product record from Ben's repo;
#    the mock is handed it, refuses what SPEC §2.4 says it must, and keeps the version bought.
SPACE="at:space/$BEN/com.example.tour/3kf2a7xqzlk2c"
curl -s -X POST $BASE/admin/purchases -d "{
  \"subject\":\"$ANNA\",\"creator\":\"$BEN\",\"product\":\"com.example.tour:3kf2a7xqzlk2c\",
  \"record\":{\"name\":\"Hidden courtyards\",\"issuer\":\"$ISSUER\",\"spaces\":[\"$SPACE\"],
            \"prices\":[{\"value\":500,\"currency\":\"EUR\",\"period\":\"once\"}],
            \"createdAt\":\"2026-12-04T00:00:00Z\"}}"

# 2. Her product cards, a page at a time (ctx.product, exp = 7 days, reissued while she owns it)
curl -s -H "Authorization: Bearer $TOKEN" \
  "$BASE/xrpc/network.eurosky.payments.getCredentials?limit=100" | jq .productCredentials

# 3. Does she own it? No tier, no expiry: a product is owned, not paid through a period
curl -s -H "Authorization: Bearer $TOKEN" \
  "$BASE/xrpc/network.eurosky.payments.checkEntitlement?subject=$ANNA&creator=$BEN&product=com.example.tour:3kf2a7xqzlk2c" | jq

# 4. A refund (or a chargeback with "product") ends it: cards stop, the space closes
curl -s -X POST $BASE/admin/refund \
  -d "{\"subject\":\"$ANNA\",\"creator\":\"$BEN\",\"product\":\"com.example.tour:3kf2a7xqzlk2c\"}"
```

## Endpoints

**XRPC (the spec surface):**

| Method | Auth | Behavior |
|---|---|---|
| `GET /xrpc/network.eurosky.payments.getCredentials` | supporter bearer session, or the supporter's own service-auth JWT (SPEC §5.0) | Freshly minted `ent+jwt` cards for the caller's active entitlements: every membership in `credentials`, and products in `productCredentials`, oldest purchase first, `limit` (1–500, default 100) at a time, with a `cursor` while more follow. Lapsed, refunded and charged-back ones simply stop appearing (SPEC §3.3). |
| `GET /xrpc/network.eurosky.payments.checkEntitlement` | the subject (session or their own service JWT) OR a service JWT (`lxm` bound) from a DID in the creator's `authorizedServices` | `{active, tier?, expiresAt?}`, or with `product` just `{active}`; everyone else gets uniform `NoStanding` (SPEC §5.2). |
| `GET /xrpc/com.atproto.managedspace.checkAccess` | service JWT from the space's own authority | `{read, write}`: `read` from the ledger, via the space→creator mapping or a purchase whose version named the space, from that same authority (a product opens only its own creator's spaces); `write` is always `false`, and a check naming no `repo` is closed. The managing-app socket, matching the permissioned-data branch lexicon (query with `space`, `repo?`, `clientId?` params). |

**Admin (demo only):** `GET /admin/identity`, `GET /admin/state`, `POST /admin/sessions` (bearer for a DID), `POST /admin/services` (register a service DID → did:key), `POST /admin/offers` (creator's `authorizedServices` and `authorizedIssuers`), `POST /admin/entitlements` (settle), `POST /admin/lapse`, `POST /admin/chargeback` (with `product`, of a purchase), `POST /admin/purchases` (the checkout: sells a product record or refuses it with `ProductRefused`), `POST /admin/refund`, `POST /admin/spaces` (space URI → creator), `POST /admin/voucher` (badge countersignature).

What real infrastructure replaces per piece: sessions → the service-auth token the supporter's own server signs (SPEC §5.0), which the mock already accepts beside them; `/admin/services` and `/admin/offers` → resolving DID documents and the creator's offer record from their PDS; `/admin/entitlements` and `/admin/purchases` → Mangopay-class wallet events, and for a purchase the product record read from the creator's repo at checkout. The XRPC surface is what stays.
