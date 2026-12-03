/**
 * Spaces-alpha pilot (PLAN 2.7): the end-to-end story on real protocol
 * primitives, everything running locally —
 *
 *   1. a spaces-enabled PDS + PLC (@atproto/dev-env, spaces-alpha snapshot)
 *   2. the mock issuer as a managing app, registered on the local PLC
 *   3. Ben's subscriber space, governed by a managedspace policy → the issuer
 *   4. Anna denied → fake tip settles → Anna admitted → reads gated post
 *   5. lapse → next credential mint denied again
 *
 * Alpha surface; demo only. Never real money, never sensitive data.
 */
import { AtpAgent } from '@atproto/api'
import { Secp256k1Keypair } from '@atproto/crypto'
import { TestNetworkNoAppView } from '@atproto/dev-env'
import * as plc from '@did-plc/lib'
import { createMockIssuer, type IssuerIdentity } from '@atproto-payments/mock-issuer'
import { readGatedRecord, requestSpaceCredential as requestCredential, resolveKemKey } from './spaces-demo.js'

const MOCK_PORT = 4025
// A hostname, not 127.0.0.1: since the alpha's 2026-11-12 release the PDS
// reaches a managing app through its guarded fetch, which refuses an IP host
// even in dev mode, and reports the refusal as the app not answering.
const MOCK_URL = `http://localhost:${MOCK_PORT}`
const SPACE_TYPE = 'network.eurosky.payments.subscribers'
const GATED_COLLECTION = 'network.eurosky.payments.gatedPost'

const step = (n: number, msg: string) => console.log(`\n[${n}] ${msg}`)
const info = (msg: string) => console.log(`    ${msg}`)

const main = async () => {
  step(1, 'Starting a local ATProto network (PLC + spaces-enabled PDS)…')
  const network = await TestNetworkNoAppView.create({})
  const sc = network.getSeedClient()
  const ben = await sc.createAccount('ben', {
    handle: 'ben.test',
    email: 'ben@test.invalid',
    password: 'ben-pass',
  })
  const anna = await sc.createAccount('anna', {
    handle: 'anna.test',
    email: 'anna@test.invalid',
    password: 'anna-pass',
  })
  info(`pds:  ${network.pds.url}`)
  info(`ben  (creator):   ${ben.did}`)
  info(`anna (supporter): ${anna.did}`)

  step(2, 'Registering the issuer on the local PLC (did:plc with a #payments_issuer service entry)…')
  const issuerKeypair = await Secp256k1Keypair.create()
  const plcClient = network.plc.getClient()
  const op = await plc.signOperation(
    {
      type: 'plc_operation',
      verificationMethods: {
        atproto: issuerKeypair.did(),
        payments_attest: issuerKeypair.did(),
      },
      rotationKeys: [issuerKeypair.did()],
      alsoKnownAs: [],
      services: {
        payments_issuer: { type: 'AtprotoPaymentIssuer', endpoint: MOCK_URL },
      },
      prev: null,
    },
    issuerKeypair,
  )
  const issuerDid = await plc.didForCreateOp(op)
  await plcClient.sendOperation(issuerDid, op)
  const managingApp = `${issuerDid}#payments_issuer`
  info(`issuer:       ${issuerDid}`)
  info(`managing app: ${managingApp}`)

  step(3, `Starting the mock issuer on ${MOCK_URL}…`)
  const identity: IssuerIdentity = {
    did: issuerDid,
    kid: `${issuerDid}#payments_attest`,
    didKey: issuerKeypair.did(),
    keypair: issuerKeypair,
  }
  const issuer = createMockIssuer(identity)
  await new Promise<void>((resolve) => issuer.server.listen(MOCK_PORT, 'localhost', resolve))
  // The PDS signs its checkAccess call with Ben's repo signing key
  // (iss = the space authority = Ben). Register it so the call verifies.
  const benSigningKey = await network.pds.ctx.actorStore.keypair(ben.did)
  issuer.registerService(ben.did, benSigningKey.did())
  info('issuer up; ben registered as a known space authority')

  step(4, 'Ben creates his subscriber space, governed by a managedspace policy → the issuer…')
  const benAgent = new AtpAgent({ service: network.pds.url })
  await benAgent.login({ identifier: ben.handle, password: 'ben-pass' })
  const created = await benAgent.com.atproto.space.createSpace({
    spaceType: SPACE_TYPE,
    skey: 'self',
    // The issuer decides every reader and writer but Ben, who is the space
    // authority and needs nobody's answer. It refuses every write.
    policy: { $type: 'com.atproto.managedspace.policy', managingApp },
  })
  const spaceUri: string = created.data.space
  info(`space: ${spaceUri}`)
  issuer.ledger.mapSpace(spaceUri, ben.did)

  step(5, 'Ben writes a subscriber-only post into the space…')
  const post = await benAgent.com.atproto.space.createRecord({
    space: spaceUri as never,
    repo: ben.did as never,
    collection: GATED_COLLECTION,
    record: {
      $type: GATED_COLLECTION,
      text: 'Gold members: the new photo series drops Friday. 📸',
      createdAt: new Date().toISOString(),
    },
  })
  const rkey = String(post.data.uri).split('/').pop() as string
  info(`gated record: ${post.data.uri}`)

  const annaAgent = new AtpAgent({ service: network.pds.url })
  await annaAgent.login({ identifier: anna.handle, password: 'anna-pass' })

  const requestSpaceCredential = () => requestCredential(annaAgent, network.pds.url, spaceUri)
  // getRecord answers are MAC'd against Ben's #atproto_kem key, which the local
  // PDS published to the local PLC when it created his account.
  const benKemKey = await resolveKemKey(ben.did, network.plc.url)
  const readGatedPost = (credential: string, key: Parameters<typeof readGatedRecord>[1]['key']) =>
    readGatedRecord(network.pds.url, {
      credential, key, space: spaceUri, repo: ben.did, collection: GATED_COLLECTION, rkey, kemKey: benKemKey,
    })

  step(6, 'Anna asks for space access BEFORE paying — the doorman phones the issuer…')
  const before = await requestSpaceCredential()
  // A refusal reads as SpaceNotFound. Anything else is the doorman failing, not
  // saying no: since the 2026-11-12 release a managing app the PDS cannot reach
  // is an UpstreamFailure, and a pilot that accepts any error passes on it.
  if (before.ok || before.error !== 'SpaceNotFound') {
    throw new Error(`expected the credential to be REFUSED before payment, got ${before.ok ? 'a credential' : `${before.error}: ${before.message}`}`)
  }
  info(`DENIED as expected (${before.error}${before.message ? `: ${before.message}` : ''})`)

  step(7, 'Anna "tips" — the fake payment settles on the issuer ledger (admin API)…')
  const settle = await fetch(`${MOCK_URL}/admin/entitlements`, {
    method: 'POST',
    body: JSON.stringify({ subject: anna.did, creator: ben.did, tier: 'gold' }),
  })
  if (!settle.ok) throw new Error('settle failed')
  info('ledger: anna → ben, tier gold, ACTIVE')

  step(8, 'Anna asks again — the doorman phones the issuer, the issuer says yes…')
  const after = await requestSpaceCredential()
  if (!after.ok) throw new Error(`expected a credential, got ${after.error}: ${after.message}`)
  info('space credential minted (bound to a key only Anna holds, ≤10 min)')

  step(9, "Anna reads Ben's subscriber-only post with the space credential…")
  const gated = await readGatedPost(after.credential, after.key)
  const value = gated.value as Record<string, unknown>
  info(`🔓 "${String(value.text)}"`)

  step(10, 'Anna lapses — the next credential mint is denied again…')
  await fetch(`${MOCK_URL}/admin/lapse`, {
    method: 'POST',
    body: JSON.stringify({ subject: anna.did, creator: ben.did }),
  })
  const lapsed = await requestSpaceCredential()
  if (lapsed.ok || lapsed.error !== 'SpaceNotFound') {
    throw new Error(`expected the credential to be REFUSED after lapse, got ${lapsed.ok ? 'a credential' : `${lapsed.error}: ${lapsed.message}`}`)
  }
  info(`DENIED again (${lapsed.error}) — billing truth IS access truth, no lists synced`)

  console.log('\n✔ pilot complete: pay → the space opens in any app; lapse → it closes.')
  console.log('  (Outstanding space credentials live ≤10 min by default — revocation happens at the')
  console.log('   mint boundary, exactly as designed in proposal 0016 and mirrored by our ≤7d cards.)')

  issuer.server.close()
  await network.close()
}

main().catch((err) => {
  console.error('\n✘ pilot failed:', err)
  process.exitCode = 1
})
