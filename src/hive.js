import { t } from './i18n.js'
import config from './config.json'

const HIVE_NODES = config.hive.rpcNodes
export const CUPOM_CUSTOM_JSON_ID = config.customJson.offersId
export const CUPOM_COMMENTS_CUSTOM_JSON_ID = config.customJson.commentsId
export function getOfferCustomJsonId(offerId) {
  if (typeof offerId !== 'string' || !offerId) return CUPOM_COMMENTS_CUSTOM_JSON_ID
  if (offerId.length <= 32) return offerId
  const compactUuid = offerId.replaceAll('-', '')
  return compactUuid.length <= 32 ? compactUuid : CUPOM_COMMENTS_CUSTOM_JSON_ID
}
const HAFSQL_ENDPOINT = config.hive.hafSqlOperationsUrl
const APP_VERSION = config.customJson.version
let rpcId = 1
let nodeIndex = 0

async function hiveRpc(method, params = []) {
  let lastError
  for (let attempt = 0; attempt < HIVE_NODES.length; attempt += 1) {
    const node = HIVE_NODES[(nodeIndex + attempt) % HIVE_NODES.length]
    try {
      const response = await fetch(node, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', method: 'condenser_api.' + method, params, id: rpcId++ }),
      })
      if (!response.ok) throw new Error(t('hive.nodeHttp', { status: response.status }))
      const payload = await response.json()
      if (payload.error) throw new Error(payload.error.message || t('hive.apiError'))
      nodeIndex = (nodeIndex + attempt) % HIVE_NODES.length
      return payload.result
    } catch (error) { lastError = error }
  }
  throw new Error(lastError?.message || t('hive.nodeUnavailable'))
}

export async function accountExists(username) {
  const result = await hiveRpc('get_accounts', [[username]])
  return Array.isArray(result) && result.length > 0
}

export async function getCupomOperations({ start, limit = 1000, customId = CUPOM_CUSTOM_JSON_ID } = {}) {
  const query = new URLSearchParams({ limit: String(Math.min(Math.max(limit, 1), config.feed.maximumOperationsPageSize)) })
  if (start) query.set('start', String(start))
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), config.hive.hafSqlTimeoutMs)
  let response
  try {
    response = await fetch(HAFSQL_ENDPOINT + encodeURIComponent(customId) + '?' + query, {
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    })
  } catch (error) {
    if (error.name === 'AbortError') throw new Error(t('hive.hafTimeout'))
    throw error
  } finally {
    clearTimeout(timeout)
  }
  if (!response.ok) throw new Error(t('hive.hafHttp', { status: response.status }))
  const payload = await response.json()
  const operations = Array.isArray(payload) ? payload
    : Array.isArray(payload.result) ? payload.result
      : Array.isArray(payload.data) ? payload.data : null
  if (!operations) throw new Error(payload.error || t('hive.hafUnexpected'))
  return operations
}

export function parseCupomOperation(operation) {
  let value
  try { value = typeof operation.json === 'string' ? JSON.parse(operation.json) : operation.json }
  catch { return null }
  if (Array.isArray(value)) value = value.length > 1 ? value[1] : value[0]
  if (!value || value.version !== APP_VERSION || typeof value.type !== 'string') return null
  const isOfferOperation = operation.custom_id === CUPOM_CUSTOM_JSON_ID && value.app === CUPOM_CUSTOM_JSON_ID
  const isComment = value.type === 'offer.comment' && typeof value.offerId === 'string' && value.offerId
  const isLegacyCommentOperation = isComment && operation.custom_id === CUPOM_COMMENTS_CUSTOM_JSON_ID && value.app === CUPOM_COMMENTS_CUSTOM_JSON_ID
  // Earlier clients put the offer's custom_id in app as well. Keep those comments readable.
  const isOfferScopedComment = isComment && operation.custom_id === getOfferCustomJsonId(value.offerId) &&
    (value.app === CUPOM_COMMENTS_CUSTOM_JSON_ID || value.app === operation.custom_id)
  if (!isOfferOperation && !isLegacyCommentOperation && !isOfferScopedComment) return null
  const author = (operation.required_posting_auths || operation.required_auths || [])[0]
  if (!author) return null
  return { operationId: String(operation.id), timestamp: operation.timestamp, author, payload: value }
}

function keychainRequest(run) {
  return new Promise((resolve, reject) => {
    if (!window.hive_keychain) return reject(new Error(t('hive.keychainMissing')))
    try {
      run(window.hive_keychain, (response) => {
        if (response?.success) resolve(response)
        else reject(new Error(response?.message || response?.error || t('hive.requestRejected')))
      })
    } catch (error) { reject(error) }
  })
}

export async function signInWithKeychain(username) {
  const normalized = username.trim().toLowerCase().replace(/^@/, '')
  if (!/^[a-z0-9][a-z0-9.-]{1,14}[a-z0-9]$/.test(normalized)) throw new Error(t('hive.invalidAccount'))
  if (!await accountExists(normalized)) throw new Error(t('hive.accountNotFound', { account: normalized }))
  const challenge = t('login.challenge', { nonce: crypto.randomUUID(), timestamp: new Date().toISOString() })
  await keychainRequest((keychain, callback) => keychain.requestSignBuffer(normalized, challenge, 'Posting', callback, null, t('login.keychainMemo')))
  sessionStorage.setItem('cupom-hive-account', normalized)
  return normalized
}

export function signOutFromHive() {
  sessionStorage.removeItem('cupom-hive-account')
}

function makeId(prefix) {
  const alphabet = '23456789abcdefghjkmnpqrstuvwxyz'
  let shortId = ''
  while (shortId.length < 12) {
    const bytes = crypto.getRandomValues(new Uint8Array(16))
    for (const byte of bytes) {
      if (byte < 248) shortId += alphabet[byte % alphabet.length]
      if (shortId.length === 12) break
    }
  }
  return prefix + '-' + shortId
}

export function makeCupomOperation(payload) {
  const isComment = payload.type === 'offer.comment'
  const app = isComment ? CUPOM_COMMENTS_CUSTOM_JSON_ID : CUPOM_CUSTOM_JSON_ID
  return {
    custom_id: isComment ? getOfferCustomJsonId(payload.offerId) : CUPOM_CUSTOM_JSON_ID,
    json: JSON.stringify({ ...payload, app, version: APP_VERSION }),
  }
}

function broadcastCupom(account, payload, label) {
  const { custom_id: customId, json } = makeCupomOperation(payload)
  return keychainRequest((keychain, callback) => {
    keychain.requestCustomJson(account, customId, 'Posting', json, label, callback)
  })
}

export function publishOffer(account, offer) {
  const offerId = makeId('of')
  const payload = {
    type: 'offer.create',
    offerId,
    offer: {
      title: offer.title.trim(),
      store: offer.store,
      kind: offer.kind,
      price: offer.price.trim(),
      oldPrice: offer.oldPrice.trim(),
      coupon: offer.coupon.trim(),
      affiliateUrl: offer.affiliateUrl.trim(),
      image: offer.image.trim(),
      description: offer.description.trim(),
      category: String(offer.category || ''),
      tags: Array.isArray(offer.tags) ? offer.tags.slice(0, 5).map((tag) => String(tag).trim()).filter(Boolean) : [],
    },
  }
  return broadcastCupom(account, payload, t('publish.keychainMemo')).then((result) => ({ ...payload, author: account, result }))
}

export function publishReply(account, offerId, body, parentId = '') {
  const payload = { type: 'offer.comment', offerId, commentId: makeId('cm'), parentId, body: body.trim() }
  return broadcastCupom(account, payload, t('comments.keychainMemo')).then((result) => ({ ...payload, author: account, result }))
}

export function voteForOffer(account, offerId, value) {
  const payload = { type: 'offer.vote', offerId, value: value ? 1 : 0 }
  return broadcastCupom(account, payload, t('offer.voteMemo'))
}

export function getStoredAccount() {
  return sessionStorage.getItem('cupom-hive-account') || ''
}

export function isSafeHttpUrl(value) {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' || url.protocol === 'http:'
  } catch { return false }
}
