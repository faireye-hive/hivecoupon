import './style.css'
import { t, locale, setLocale } from './i18n.js'
import config from './config.json'
import { getCupomOperations, parseCupomOperation, getStoredAccount, isSafeHttpUrl, publishOffer, publishReply, signInWithKeychain, signOutFromHive, voteForOffer, CUPOM_CUSTOM_JSON_ID, CUPOM_COMMENTS_CUSTOM_JSON_ID, getOfferCustomJsonId, makeCupomOperation } from './hive.js'

const icon = (name, size = 18) => {
  const paths = config.ui.icons
  return '<svg aria-hidden="true" width="' + size + '" height="' + size + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' + (paths[name] || '') + '</svg>'
}

const stores = config.stores.map(({ className, ...store }) => ({ ...store, cls: className }))
const categories = config.categories
const categoryLabel = (category) => t('categories.' + (categories.find(({ name }) => name === category)?.key || 'other'))
let offers = []
let rawOperations = []
const operationCursors = { [CUPOM_CUSTOM_JSON_ID]: '', [CUPOM_COMMENTS_CUSTOM_JSON_ID]: '' }
const operationStreamsHaveMore = { [CUPOM_CUSTOM_JSON_ID]: false, [CUPOM_COMMENTS_CUSTOM_JSON_ID]: false }
const operationStreams = [CUPOM_CUSTOM_JSON_ID, CUPOM_COMMENTS_CUSTOM_JSON_ID]
const offerCommentCursors = new Map()
const offerCommentsHaveMore = new Map()
const offerCommentFetchState = new Map()
const offerCommentRequests = new Map()
const OPERATIONS_PAGE_SIZE = config.feed.operationsPageSize
let activeTab = 'featured'
let searchTerm = ''
let activeCategory = ''
let activeStore = ''
let displayMode = 'grid'
let savedOffers = new Set()
try { savedOffers = new Set(JSON.parse(localStorage.getItem('cupom:saved-offers') || '[]')) } catch { /* Ignore malformed browser storage. */ }
let currentAccount = getStoredAccount()
let routeSearchToken = 0

const escapeHTML = (value = '') => String(value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char])
const cleanBody = (value = '') => value.replace(/<[^>]*>/g, ' ').replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/[*_\x60>#]/g, '').replace(/\s+/g, ' ').trim()
const timeAgo = (value) => {
  const date = new Date(/[zZ]|[+-]\d\d:\d\d$/.test(value) ? value : value + 'Z')
  if (Number.isNaN(date.getTime())) return t('time.now')
  const mins = Math.max(0, Math.floor((Date.now() - date.getTime()) / 60000))
  if (mins < 1) return t('time.now')
  if (mins < 60) return t('time.minutes', { count: mins })
  if (mins < 1440) return t('time.hours', { count: Math.floor(mins / 60) })
  return t('time.days', { count: Math.floor(mins / 1440) })
}
const brlFormatter = new Intl.NumberFormat(config.display.locale, { style: 'currency', currency: config.display.currency })
for (const [name, value] of Object.entries(config.ui.theme)) document.documentElement.style.setProperty('--' + name.replace(/[A-Z]/g, (letter) => '-' + letter.toLowerCase()), value)
document.documentElement.style.setProperty('--button-height', config.ui.buttons.height)
document.documentElement.style.setProperty('--button-radius', config.ui.buttons.radius)
document.documentElement.lang = locale
document.title = t('meta.title')
document.querySelector('meta[name="description"]')?.setAttribute('content', t('meta.description'))

function parseBRLPrice(value) {
  const text = String(value ?? '').trim().replace(/^(?:R\$|BRL)\s*/i, '')
  const brazilian = /^(?:\d+|\d{1,3}(?:\.\d{3})+)(?:,\d{1,2})?$/
  const decimalPoint = /^\d+\.\d{1,2}$/
  if (brazilian.test(text)) return Number(text.replaceAll('.', '').replace(',', '.'))
  if (decimalPoint.test(text)) return Number(text)
  return NaN
}

function displayPrice(value) {
  const amount = parseBRLPrice(value)
  return Number.isFinite(amount) ? brlFormatter.format(amount) : String(value ?? '').trim()
}

function offerKindLabel(kind) {
  if (['Cupom', 'Coupon'].includes(kind)) return t('publish.couponKind')
  if (['Oferta', 'Deal'].includes(kind)) return t('publish.offerKind')
  return escapeHTML(kind || t('publish.offerKind'))
}

function renderOfferPrice(offer, className = 'price-row') {
  const price = displayPrice(offer.price) || t('offer.priceOnRequest')
  const oldPrice = displayPrice(offer.oldPrice)
  const discount = offerDiscount(offer)
  const flame = discount >= 50
    ? `<span class="price-flame" role="img" aria-label="${t('offer.discount', { discount })}" title="${t('offer.discountTitle', { discount })}">${icon('flame', 16)}</span>`
    : ''
  return `<div class="${className}">
    <strong>${escapeHTML(price)}${flame}</strong>
    ${oldPrice ? `<del class="old-price">${escapeHTML(oldPrice)}</del>` : ''}
  </div>`
}

function offerDiscount(offer) {
  const price = parseBRLPrice(offer.price)
  const previous = parseBRLPrice(offer.oldPrice)
  if (!Number.isFinite(price) || !Number.isFinite(previous) || previous <= price) return 0
  return Math.floor((previous - price) * 100 / previous)
}
const findStore = (name) => stores.find((store) => store.name === name)
function offerCategory(offer) {
  const storedCategory = categories.find(({ name, key }) => name === offer.category || key === offer.category)
  if (storedCategory) return storedCategory.name
  const text = `${offer.title || ''} ${offer.description || ''}`.toLowerCase()
  const inferredCategory = categories.find(({ key, keywords = [] }) => key !== 'other' && keywords.some((keyword) => text.includes(keyword.toLowerCase())))
  return inferredCategory?.name || categories.find(({ key }) => key === 'other')?.name || ''
}
const offerHref = (id) => '#offer/' + encodeURIComponent(id)
const getRouteOfferId = () => {
  const match = location.hash.match(/^#offer\/(.+)$/) || location.hash.match(/^#offer-(.+)$/)
  if (!match) return ''
  try { return decodeURIComponent(match[1]) } catch { return match[1] }
}

document.querySelector('#app').innerHTML = [
  `<header class="site-header">
    <div class="nav-wrap">
      <a class="brand" href="#top" aria-label="CUpom — ${t('navigation.home')}">
        <span class="brand-icon">${icon('tag', 23)}</span><span>CUpom<span class="brand-dot">.</span></span>
      </a>
      <nav class="main-nav" id="main-nav" aria-label="${t('navigation.mainLabel')}">
        <a class="nav-link nav-link-active" href="#top">${t('navigation.home')}</a>
        <a class="nav-link" href="#deal-list">${t('navigation.offers')}</a>
        <a class="nav-link" href="#deal-list" data-quick-filter="coupons">${icon('tag', 16)} ${t('navigation.coupons')}</a>
        <button class="nav-link nav-action" type="button" data-quick-filter="favorites" aria-pressed="false">${t('navigation.favorites')}</button>
        <a class="nav-link" href="#deal-categories">${icon('grid', 16)} ${t('navigation.categories')}</a>
        <button class="nav-link nav-action" type="button" id="language-button" aria-label="${t('navigation.changeLanguage')}">${locale === 'en' ? 'PT' : 'EN'}</button>
      </nav>
      <label class="search-box">${icon('search', 19)}
        <input id="search-input" type="search" aria-label="${t('navigation.search')}" placeholder="${t('navigation.search')}" autocomplete="off">
      </label>
      <button type="button" class="post-button" id="post-button" aria-label="${t('navigation.publish')}">${icon('plus', 18)}<span>${t('navigation.publish')}</span></button>
      <button type="button" class="profile-button" id="profile-button" aria-label="${t('navigation.loginWithKeychain')}">${icon('user', 18)}<span class="account-label">${t('navigation.login')}</span></button>
      <button type="button" class="mobile-menu" aria-label="${t('navigation.openMenu')}" aria-expanded="false" aria-controls="main-nav">${icon('menu', 20)}</button>
    </div>
  </header>`,
  `<main id="top" class="page-shell">
    <section class="welcome-row" aria-labelledby="welcome-title">
      <div class="welcome-content">
        <p class="eyebrow">${t('hero.eyebrow')}</p>
        <h1 id="welcome-title">${t('hero.title')}</h1>
        <p class="welcome-copy">${t('hero.description')}</p>
        <div class="hero-actions"><a class="hero-cta" href="#deal-list">${t('hero.cta')} ${icon('arrowRight', 22)}</a></div>
      </div>
      <div class="hero-art" aria-hidden="true">
        <svg class="shopping-illustration" viewBox="0 0 600 360" fill="none">
          <path d="M54 231C88 172 131 179 174 102C222 18 332 10 391 89C442 157 541 129 570 216C600 304 537 333 458 333H119C36 333 12 294 54 231Z" fill="#FEE2E2"/>
          <path d="M108 229L190 202H264L224 229Z" fill="#FFF7F7"/>
          <rect x="108" y="229" width="119" height="104" rx="8" fill="#FFF"/>
          <path d="M227 229L264 202V309L227 333Z" fill="#FECACA"/>
          <path d="M153 229L206 202H230L178 229V260H153Z" fill="#EF4444"/>
          <path d="M294 111H449Q462 111 465 125L505 314Q509 333 490 333H300Z" fill="#B91C1C"/>
          <path d="M267 111H432Q445 111 447 126L463 314Q465 333 446 333H246Q226 333 230 313L252 127Q254 111 267 111Z" fill="#EF4444"/>
          <path d="M303 132C305 72 325 42 354 42C386 42 407 73 407 132" stroke="#111827" stroke-width="12" stroke-linecap="round"/>
          <path d="M403 139L429 151L447 218Q449 226 441 230L382 258Q373 262 369 253L344 198Q341 191 346 186L389 145Z" fill="white"/>
          <circle cx="402" cy="160" r="6" fill="#B91C1C"/>
          <path d="M402 139V160" stroke="#DC2626" stroke-width="4" stroke-linecap="round"/>
          <g stroke="#EF4444" stroke-width="6" stroke-linecap="round">
            <path d="M378 225L414 186"/>
            <circle cx="378" cy="195" r="9"/><circle cx="414" cy="218" r="9"/>
            <path d="M498 97L509 67M522 116L548 96M532 140L561 135"/>
          </g>
        </svg>
      </div>
    </section>
    <section class="category-strip" id="deal-categories" aria-label="${t('categories.label')}">
      ${categories.map((category) => `<button type="button" class="category-tile" data-category="${category.name}" aria-pressed="false"><span class="category-tile-icon">${icon(category.icon, 32)}</span><span>${t('categories.' + category.key)}</span></button>`).join('')}
    </section>`,
  `<section class="feed-layout" id="deal-list">
    <div class="feed-column">
      <div class="feed-heading"><h2>${t('feed.featured')}</h2><button type="button" class="refresh-button" id="refresh-button">${icon('refresh', 17)} ${t('feed.refresh')}</button></div>
      <div class="feed-head"><div class="tabs" role="tablist" aria-label="${t('feed.sortLabel')}">
        ${['featured', 'recent', 'coupons', 'cheapest', 'hot'].map((key, i) => `<button type="button" role="tab" aria-selected="${i === 0}" class="feed-tab ${i === 0 ? 'active' : ''}" data-tab="${key}">${key === 'featured' ? icon('flame', 15) : key === 'recent' ? icon('clock', 15) : key === 'coupons' ? icon('tag', 15) : key === 'cheapest' ? '↓' : icon('trend', 15)} ${t('feed.' + key)}</button>`).join('')}
      </div><div class="feed-tools"><label class="store-filter-wrap">${icon('store', 15)}<select id="store-filter" aria-label="${t('feed.storeFilter')}"><option value="">${t('feed.allStores')}</option>${stores.map((store) => `<option value="${store.name}">${store.name}</option>`).join('')}</select></label><div class="view-toggle" role="group" aria-label="${t('feed.viewMode')}"><button type="button" data-view="list" aria-pressed="false" aria-label="${t('feed.listView')}">${icon('list', 17)}</button><button type="button" data-view="grid" aria-pressed="true" aria-label="${t('feed.gridView')}">${icon('grid', 17)}</button></div></div></div>
      <div id="feed-status" class="feed-status" role="status">${t('feed.loading')}</div>
      <div id="offer-list" class="deal-list grid-view"></div>
      <button type="button" id="load-more" class="load-more-button" hidden>${t('feed.loadMore')}</button>
    </div>
    <aside class="sidebar" aria-label="${t('sidebar.label')}">
      <section class="side-card coupon-promo-card">
        <div class="coupon-promo-art">${icon('tag', 47)}<b>%</b></div><div><h2>${t('sidebar.exclusiveCoupons')}</h2><p>${t('sidebar.couponDescription')}</p><button type="button" class="coupon-promo-button" data-quick-filter="coupons">${t('sidebar.viewCoupons')} ${icon('arrowRight', 16)}</button></div>
      </section>
      <section class="side-card join-card">
        <span class="side-icon">${icon('user', 20)}</span><h2>${t('sidebar.foundDeal')}</h2><p>${t('sidebar.joinDescription')}</p><button type="button" class="primary-button" id="join-button">${t('login.connectKeychain')} ${icon('arrow', 16)}</button><button class="share-site-button" id="share-site">${t('sidebar.shareSite')} ${icon('whatsapp', 16)}</button>
      </section>
    </aside>
  </section>`,
  '<section id="offer-page" class="offer-page" hidden aria-live="polite"></section><footer class="site-footer"><span>' + t('footer.copyright', { year: new Date().getFullYear() }) + '</span><span>' + t('footer.description') + '</span><a href="https://peakd.com" target="_blank" rel="noopener noreferrer">' + t('footer.exploreHive') + ' ↗</a></footer></main><div class="toast" id="toast" role="status"></div>',
  '<dialog id="login-dialog" class="publish-dialog"><form id="login-form"><button type="button" class="dialog-close" data-close="login-dialog" aria-label="' + t('login.close') + '">×</button><span class="dialog-mark">' + icon('user', 22) + '</span><p class="eyebrow">' + t('login.secure') + '</p><h2>' + t('login.title') + '</h2><p class="dialog-copy">' + t('login.description') + '</p><label>' + t('login.account') + '<input name="username" placeholder="' + t('login.usernamePlaceholder') + '" autocomplete="username" required minlength="3" maxlength="16"></label><p class="form-error" id="login-error"></p><button class="primary-button" type="submit">' + t('login.connect') + ' ' + icon('arrow', 16) + '</button><small class="security-note">' + t('login.neverPasteKey') + '</small></form></dialog>',
  '<dialog id="publish-dialog" class="publish-dialog wide-dialog"><form id="offer-form"><button type="button" class="dialog-close" data-close="publish-dialog" aria-label="' + t('publish.close') + '">×</button><span class="dialog-mark">' + icon('tag', 22) + '</span><p class="eyebrow">CUSTOM_JSON · ' + CUPOM_CUSTOM_JSON_ID + '</p><h2>' + t('publish.title') + '</h2><p class="dialog-copy">' + t('publish.description') + '</p><label>' + t('publish.titleLabel') + '<input name="title" required maxlength="120" placeholder="' + t('publish.titlePlaceholder') + '"></label><div class="form-row"><label>' + t('publish.store') + '<select name="store" required>' + stores.map((store) => '<option value="' + store.name + '">' + store.name + '</option>').join('') + '<option value="__other__">' + t('publish.otherStore') + '</option></select></label><label>' + t('publish.kind') + '<select name="kind"><option value="Oferta">' + t('publish.offerKind') + '</option><option value="Cupom">' + t('publish.couponKind') + '</option></select></label></div><label id="custom-store-field" hidden>' + t('publish.customStore') + '<input name="customStore" maxlength="80" pattern=".*\\S.*" placeholder="' + t('publish.customStorePlaceholder') + '" disabled></label><div class="form-row"><label>' + t('publish.category') + '<select name="category">' + categories.map((category) => '<option value="' + category.name + '">' + t('categories.' + category.key) + '</option>').join('') + '</select></label><label>' + t('publish.tags') + '<input name="tags" maxlength="100" placeholder="' + t('publish.tagsPlaceholder') + '"></label></div><div class="form-row"><label>' + t('publish.currentPrice') + '<input name="price" required maxlength="30" placeholder="179,90"></label><label>' + t('publish.oldPrice') + '<input name="oldPrice" maxlength="30" placeholder="' + t('publish.optional') + '"></label></div><div class="form-row"><label>' + t('publish.couponCode') + '<input name="coupon" maxlength="40" placeholder="' + t('publish.optional') + '"></label><label>' + t('publish.imageUrl') + '<input name="image" type="url" placeholder="https://… (' + t('publish.optional') + ')"></label></div><label>' + t('publish.affiliateUrl') + '<input name="affiliateUrl" type="url" required placeholder="https://sua-loja.com/produto"></label><label>' + t('publish.details') + '<textarea name="description" rows="3" maxlength="600" placeholder="' + t('publish.detailsPlaceholder') + '"></textarea></label><p class="form-error" id="offer-error"></p><button class="primary-button" type="submit">' + t('publish.submit') + ' ' + icon('arrow', 16) + '</button></form></dialog>',
].join('')

function showToast(message) {
  const toast = document.querySelector('#toast')
  toast.textContent = message
  toast.classList.add('show')
  window.setTimeout(() => toast.classList.remove('show'), 3000)
}

function setAccountUI() {
  document.querySelector('.account-label').textContent = currentAccount ? '@' + currentAccount : t('navigation.login')
  document.querySelector('#profile-button').setAttribute('aria-label', currentAccount ? t('navigation.logout', { account: currentAccount }) : t('navigation.loginWithKeychain'))
  document.querySelector('#join-button').innerHTML = (currentAccount ? '@' + escapeHTML(currentAccount) : t('login.connectKeychain')) + ' ' + icon('arrow', 16)
}
function openLogin() {
  const error = document.querySelector('#login-error')
  error.textContent = window.hive_keychain
    ? ''
    : t('login.extensionMissing')
  document.querySelector('#login-dialog').showModal()
}
function requireAccount() {
  if (currentAccount) return true
  openLogin()
  return false
}

function renderOfferThumbnail(offer) {
  if (isSafeHttpUrl(offer.image)) {
    return `<img class="real-offer-image" src="${escapeHTML(offer.image)}" alt="" loading="lazy" referrerpolicy="no-referrer">`
  }
  const store = findStore(offer.store)
  return `<div class="deal-art ${store?.cls || ''}" aria-hidden="true"><span class="art-symbol">${escapeHTML(store?.mark || '%')}</span></div>`
}

function renderOfferMedia(offer) {
  const discount = offerDiscount(offer)
  let sticker = ''
  if (discount) {
    sticker = `<span class="promo-sticker" aria-label="${t('offer.discount', { discount })}">
      <span class="promo-sticker-icon">${icon('tag', 13)}</span><span>${t('offer.off', { discount })}</span>
    </span>`
  } else if (offer.coupon) {
    sticker = `<span class="promo-sticker promo-sticker-coupon">
      <span class="promo-sticker-icon">${icon('tag', 13)}</span><span>${t('offer.coupon')}</span>
    </span>`
  }
  return `<div class="deal-media">${renderOfferThumbnail(offer)}${sticker}</div>`
}

function renderOffers() {
  const root = document.querySelector('#offer-list')
  let list = [...offers]
  document.querySelectorAll('[data-category-count]').forEach((node) => {
    node.textContent = String(offers.filter(({ offer }) => offerCategory(offer) === node.dataset.categoryCount).length)
  })
  document.querySelector('.feed-heading h2').textContent = t(activeTab === 'favorites' ? 'feed.myFavorites' : 'feed.' + activeTab)
  document.querySelector('[data-quick-filter="favorites"]').setAttribute('aria-pressed', String(activeTab === 'favorites'))
  if (activeTab === 'favorites') list = list.filter(({ id }) => savedOffers.has(id))
  if (activeTab === 'coupons') list = list.filter(({ offer }) => ['Cupom', 'Coupon'].includes(offer.kind) || offer.coupon)
  if (activeStore) list = list.filter(({ offer }) => offer.store === activeStore)
  if (activeCategory) list = list.filter(({ offer }) => offerCategory(offer) === activeCategory)
  if (activeTab === 'cheapest') {
    const sortablePrice = ({ offer }) => {
      const amount = parseBRLPrice(offer.price)
      return Number.isFinite(amount) ? amount : Infinity
    }
    list.sort((a, b) => sortablePrice(a) - sortablePrice(b))
  }
  if (activeTab === 'featured') list.sort((a, b) => voteCount(b) - voteCount(a))
  if (activeTab === 'hot') list.sort((a, b) => (voteCount(b) + b.comments.length * 2) - (voteCount(a) + a.comments.length * 2))
  if (searchTerm) list = list.filter((item) => (item.offer.title + ' ' + item.author + ' ' + item.offer.store + ' ' + offerCategory(item.offer) + ' ' + (item.offer.tags || []).join(' ') + ' ' + (item.offer.coupon || '') + ' ' + (item.offer.description || '')).toLowerCase().includes(searchTerm))
  const feedStatus = document.querySelector('#feed-status')
  feedStatus.textContent = list.length === 1 ? t('feed.countOne') : t('feed.countMany', { count: list.length })
  if (!list.length) {
    const empty = offers.length ? t('feed.emptyFiltered') : t('feed.empty')
    const detail = offers.length ? t('feed.emptyFilteredHelp') : t('feed.emptyHelp')
    root.innerHTML = '<div class="empty-state"><div class="empty-icon">' + icon('search', 24) + '</div><strong>' + empty + '</strong><span>' + detail + '</span><button class="clear-filter">' + (offers.length ? t('feed.clearFilters') : t('feed.firstOffer')) + '</button></div>'
    root.querySelector('.clear-filter').addEventListener('click', () => {
      if (!offers.length) { if (requireAccount()) document.querySelector('#publish-dialog').showModal(); return }
      activeTab = 'featured'
      document.querySelectorAll('[data-tab]').forEach((tab) => { const selected = tab.dataset.tab === activeTab; tab.classList.toggle('active', selected); tab.setAttribute('aria-selected', String(selected)) })
      document.querySelectorAll('[data-category]').forEach((button) => button.setAttribute('aria-pressed', 'false'))
      searchTerm = ''; activeCategory = ''; activeStore = ''; document.querySelector('#search-input').value = ''; document.querySelector('#store-filter').value = activeStore; document.querySelectorAll('[data-category]').forEach((button) => button.classList.remove('is-active')); renderOffers()
    })
    return
  }
  root.innerHTML = list.map((discussion) => {
    const item = discussion.offer
    const title = escapeHTML(item.title || t('offer.community'))
    const description = escapeHTML(cleanBody(String(item.description || '')))
    const author = escapeHTML(discussion.author)
    const voted = currentAccount && discussion.votes[currentAccount] === 1
    const category = offerCategory(item)
    const tags = Array.isArray(item.tags) ? item.tags.slice(0, 3) : []
    const tagChips = tags.map((tag) => `<span class="deal-tag">${escapeHTML(tag)}</span>`).join('')
    const saved = savedOffers.has(discussion.id)
    const coupon = item.coupon ? '<button class="coupon-code" data-copy="' + escapeHTML(item.coupon) + '" aria-label="' + t('offer.copyCoupon') + '">' + icon('tag', 15) + ' <b>' + escapeHTML(item.coupon) + '</b><span>' + t('offer.copy') + '</span></button>' : ''
    const href = offerHref(discussion.id)
    return `<article class="deal-card" id="offer-${escapeHTML(discussion.id)}" data-offerid="${escapeHTML(discussion.id)}">
      <div class="deal-content">
        ${renderOfferMedia(item)}
        <div class="deal-info">
          <span class="deal-category">${escapeHTML(categoryLabel(category))}</span>
          <h3>${title}</h3>
          <p class="deal-store">${icon('tag', 14)} ${escapeHTML(item.store || t('offer.store'))}</p>
          ${description ? `<p class="deal-description">${description}</p>` : ''}
          ${tagChips ? `<div class="deal-tags">${tagChips}</div>` : ''}
          ${coupon}
        </div>
        <div class="deal-promotion">
          <span class="deal-promo-label">${icon(offerDiscount(item) >= 50 ? 'flame' : 'tag', 15)} ${offerDiscount(item) >= 50 ? t('offer.unmissable') : item.coupon ? t('offer.couponAvailable') : t('offer.communityOffer')}</span>
          ${renderOfferPrice(item, 'price-row deal-price')}
          <a class="deal-cta" href="${href}" aria-label="${t('offer.viewAria', { title })}">${t('offer.view')} ${icon('arrowRight', 17)}</a>
        </div>
      </div>
      <div class="deal-card-bottom">
        <div class="deal-byline">
          <a class="username" href="https://peakd.com/@${encodeURIComponent(discussion.author)}" target="_blank" rel="noopener noreferrer" aria-label="${t('offer.viewOnPeakd', { account: author })}">
            <span class="avatar" aria-hidden="true">${escapeHTML(discussion.author.slice(0, 1).toUpperCase())}</span>
            <span class="username-handle">@${author}</span>${icon('external', 12)}
          </a>
          <span class="time">${timeAgo(discussion.created)}</span>
        </div>
        <div class="deal-actions">
          <button type="button" class="vote-button ${voted ? 'voted' : ''}" data-vote aria-pressed="${Boolean(voted)}" aria-label="${t(voted ? 'offer.unvote' : 'offer.vote')}">${icon('flame', 17)} <b>${voteCount(discussion)}</b></button>
          <a class="comment-button" href="${href}" aria-label="${t('offer.openComments')}">${icon('message', 16)} <span>${discussion.comments.length}</span></a>
          <button type="button" class="share-button" data-share aria-label="${t('offer.shareWhatsapp')}">${icon('whatsapp', 17)}</button>
          <button type="button" class="save-button ${saved ? 'is-saved' : ''}" data-save aria-pressed="${saved}" aria-label="${t(saved ? 'offer.unsave' : 'offer.save')}" title="${t(saved ? 'offer.unsave' : 'offer.save')}">${icon('bookmark', 17)}</button>
        </div>
      </div>
    </article>`
  }).join('')
  root.classList.toggle('grid-view', displayMode === 'grid')
  root.querySelectorAll('[data-copy]').forEach((button) => button.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(button.dataset.copy); button.querySelector('span').textContent = t('toast.copied') }
    catch { showToast(t('toast.copyFailed', { code: button.dataset.copy })) }
  }))
  root.querySelectorAll('[data-share]').forEach((button) => button.addEventListener('click', () => {
    const article = button.closest('.deal-card')
    const item = offers.find((entry) => entry.id === article.dataset.offerid)
    const shareUrl = new URL(location.href)
    shareUrl.hash = offerHref(item.id).slice(1)
    const link = shareUrl.toString()
    window.open('https://wa.me/?text=' + encodeURIComponent(item.offer.title + ' — ' + (item.offer.price || '') + ' ' + link), '_blank', 'noopener,noreferrer')
  }))
  root.querySelectorAll('[data-save]').forEach((button) => button.addEventListener('click', () => {
    const id = button.closest('.deal-card').dataset.offerid
    if (savedOffers.has(id)) savedOffers.delete(id)
    else savedOffers.add(id)
    try { localStorage.setItem('cupom:saved-offers', JSON.stringify([...savedOffers])) } catch { showToast(t('offer.saveFailed')) }
    renderOffers()
    showToast(savedOffers.has(id) ? t('offer.saved') : t('offer.unsaved'))
  }))
  root.querySelectorAll('[data-vote]').forEach((button) => button.addEventListener('click', async () => {
    if (!requireAccount()) return
    const article = button.closest('.deal-card')
    const item = offers.find((entry) => entry.id === article.dataset.offerid)
    const voted = item.votes[currentAccount] === 1
    button.disabled = true
    try {
      const value = voted ? 0 : 1
      await voteForOffer(currentAccount, item.id, value)
      addPendingOperation(currentAccount, { type: 'offer.vote', offerId: item.id, value })
      await loadOffers()
      showToast(voted ? t('offer.voteRemoved') : t('offer.votePublished'))
    }
    catch (error) { showToast(error.message) }
    finally { button.disabled = false }
  }))
}

function voteCount(offer) { return Object.values(offer.votes).filter((value) => value === 1).length }

function addPendingOperation(author, payload) {
  rawOperations.push({
    ...makeCupomOperation(payload),
    id: 'local-' + Date.now() + '-' + Math.random(),
    timestamp: new Date().toISOString(),
    required_posting_auths: [author],
  })
  rebuildOffers()
}

function rebuildOffers() {
  const events = rawOperations.map(parseCupomOperation).filter(Boolean)
  events.sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp))
  const byId = new Map()
  for (const event of events) {
    const data = event.payload
    if (data.type === 'offer.create' && data.offerId && data.offer && !byId.has(data.offerId)) {
      byId.set(data.offerId, { id: data.offerId, author: event.author, created: event.timestamp, offer: data.offer, votes: {}, comments: [] })
      continue
    }
    const offer = byId.get(data.offerId)
    if (!offer) continue
    if (data.type === 'offer.vote') offer.votes[event.author] = Number(data.value) === 1 ? 1 : 0
    if (data.type === 'offer.comment' && data.commentId && !offer.comments.some((comment) => comment.id === data.commentId)) {
      offer.comments.push({ id: data.commentId, parentId: data.parentId || '', author: event.author, body: data.body || '', created: event.timestamp })
    }
  }
  offers = [...byId.values()].sort((a, b) => new Date(b.created) - new Date(a.created))
}

async function loadOffers() {
  const status = document.querySelector('#feed-status')
  status.textContent = t('feed.loading')
  status.classList.remove('error-status')
  try {
    const pages = await Promise.all(operationStreams.map(async (customId) => ({ customId, operations: await getCupomOperations({ limit: OPERATIONS_PAGE_SIZE, customId }) })))
    for (const { customId, operations } of pages) {
      operationCursors[customId] = operations.length ? String(operations[operations.length - 1].id) : ''
      operationStreamsHaveMore[customId] = operations.length === OPERATIONS_PAGE_SIZE
      rawOperations = mergeOperations(rawOperations, operations)
    }
    rebuildOffers()
    renderOffers()
    renderCurrentRoute()
    document.querySelector('#load-more').hidden = !operationStreamsHaveMore[CUPOM_CUSTOM_JSON_ID] && !operationStreamsHaveMore[CUPOM_COMMENTS_CUSTOM_JSON_ID]
  } catch (error) {
    renderOffers()
    renderCurrentRoute()
    status.textContent = t('feed.loadFailure', { error: error.message })
    status.classList.add('error-status')
  }
}

function mergeOperations(existing, incoming) {
  const byId = new Map(existing.map((operation) => [String(operation.id), operation]))
  incoming.forEach((operation) => byId.set(String(operation.id), operation))
  return [...byId.values()]
}

async function loadOlderOperations() {
  const button = document.querySelector('#load-more')
  if (button.disabled || !operationStreams.some((customId) => operationStreamsHaveMore[customId] && operationCursors[customId])) return
  button.disabled = true
  button.textContent = t('feed.loadingMore')
  try {
    await Promise.all(operationStreams.filter((customId) => operationStreamsHaveMore[customId] && operationCursors[customId]).map(fetchOlderStream))
    rebuildOffers()
    renderOffers()
    renderCurrentRoute()
    button.hidden = !operationStreams.some((customId) => operationStreamsHaveMore[customId])
  } catch (error) {
    showToast(t('feed.olderOperationsFailure', { error: error.message }))
  } finally {
    button.disabled = false
    button.textContent = t('feed.loadMore')
  }
}

async function fetchOlderStream(customId) {
  const cursor = operationCursors[customId]
  const older = await getCupomOperations({ start: cursor, limit: OPERATIONS_PAGE_SIZE, customId })
  if (!older.length || String(older[older.length - 1].id) === cursor) {
    operationStreamsHaveMore[customId] = false
    return older
  }
  rawOperations = mergeOperations(rawOperations, older)
  operationCursors[customId] = String(older[older.length - 1].id)
  operationStreamsHaveMore[customId] = older.length === OPERATIONS_PAGE_SIZE
  return older
}

async function loadOfferComments(offerId, older = false) {
  if (offerCommentRequests.has(offerId)) return offerCommentRequests.get(offerId)
  const state = older ? 'loading-more' : 'loading'
  offerCommentFetchState.set(offerId, state)
  const current = offers.find((entry) => entry.id === offerId)
  if (current && getRouteOfferId() === offerId) renderOfferPage(current)
  const request = (async () => {
    try {
      const cursor = older ? offerCommentCursors.get(offerId) : ''
      const customId = getOfferCustomJsonId(offerId)
      const operations = await getCupomOperations({ customId, start: cursor, limit: OPERATIONS_PAGE_SIZE })
      const validComments = operations.filter((operation) => {
        const parsed = parseCupomOperation(operation)
        return parsed?.payload.type === 'offer.comment' && parsed.payload.offerId === offerId
      })
      rawOperations = mergeOperations(rawOperations, validComments)
      offerCommentCursors.set(offerId, operations.length ? String(operations[operations.length - 1].id) : '')
      offerCommentsHaveMore.set(offerId, operations.length === OPERATIONS_PAGE_SIZE)
      rebuildOffers()
      offerCommentFetchState.set(offerId, 'loaded')
      renderOffers()
      const refreshed = offers.find((entry) => entry.id === offerId)
      if (refreshed && getRouteOfferId() === offerId) renderOfferPage(refreshed)
    } catch (error) {
      offerCommentFetchState.set(offerId, 'error')
      const refreshed = offers.find((entry) => entry.id === offerId)
      if (refreshed && getRouteOfferId() === offerId) renderOfferPage(refreshed, error.message)
    } finally {
      offerCommentRequests.delete(offerId)
    }
  })()
  offerCommentRequests.set(offerId, request)
  return request
}

function renderCurrentRoute() {
  const offerId = getRouteOfferId()
  const page = document.querySelector('#offer-page')
  const homeElements = [document.querySelector('.welcome-row'), document.querySelector('.category-strip'), document.querySelector('.feed-layout'), document.querySelector('.site-footer')]
  homeElements.forEach((element) => { element.hidden = Boolean(offerId) })
  page.hidden = !offerId
  if (!offerId) return

  const discussion = offers.find((entry) => entry.id === offerId)
  if (discussion) {
    renderOfferPage(discussion)
    if (getOfferCustomJsonId(discussion.id) !== CUPOM_COMMENTS_CUSTOM_JSON_ID && !offerCommentFetchState.has(discussion.id)) loadOfferComments(discussion.id)
    window.scrollTo({ top: 0, behavior: 'smooth' })
    return
  }
  page.innerHTML = `<div class="offer-not-found"><a href="#top" class="offer-back">${icon('arrow', 15)} ${t('offer.back')}</a><div class="empty-state"><strong>${t('offer.searching')}</strong><span>${t('offer.history')}</span></div></div>`
  findOfferInHistory(offerId)
}

async function findOfferInHistory(offerId) {
  const token = ++routeSearchToken
  try {
    while (operationStreamsHaveMore[CUPOM_CUSTOM_JSON_ID] && operationCursors[CUPOM_CUSTOM_JSON_ID] && token === routeSearchToken && getRouteOfferId() === offerId) {
      await fetchOlderStream(CUPOM_CUSTOM_JSON_ID)
      rebuildOffers()
      const discussion = offers.find((entry) => entry.id === offerId)
      if (discussion) {
        while (operationStreamsHaveMore[CUPOM_COMMENTS_CUSTOM_JSON_ID] && operationCursors[CUPOM_COMMENTS_CUSTOM_JSON_ID] && token === routeSearchToken && getRouteOfferId() === offerId) {
          const commentsLoaded = rawOperations.map(parseCupomOperation).filter((event) => event?.payload.type === 'offer.comment')
          if (!operationStreamsHaveMore[CUPOM_COMMENTS_CUSTOM_JSON_ID]) break
          if (commentsLoaded.length) {
            const oldestLoaded = commentsLoaded.reduce((oldest, event) => new Date(event.timestamp) < new Date(oldest.timestamp) ? event : oldest)
            if (new Date(oldestLoaded.timestamp) <= new Date(discussion.created)) break
          }
          await fetchOlderStream(CUPOM_COMMENTS_CUSTOM_JSON_ID)
          rebuildOffers()
        }
        renderOffers()
        renderCurrentRoute()
        return
      }
    }
    if (token === routeSearchToken && getRouteOfferId() === offerId) {
      document.querySelector('#offer-page').innerHTML = `<div class="offer-not-found"><a href="#top" class="offer-back">${icon('arrow', 15)} ${t('offer.back')}</a><div class="empty-state"><strong>${t('offer.notFound')}</strong><span>${t('offer.notFoundHelp')}</span></div></div>`
    }
  } catch (error) {
    if (token === routeSearchToken) document.querySelector('#offer-page').innerHTML = `<div class="offer-not-found"><a href="#top" class="offer-back">${icon('arrow', 15)} ${t('offer.back')}</a><div class="empty-state"><strong>${t('offer.openFailed')}</strong><span>${escapeHTML(error.message)}</span></div></div>`
  }
}

function renderOfferComment(reply, parent) {
  const author = escapeHTML(reply.author)
  const replyContext = reply.parentId
    ? `<div class="offer-comment-context">${parent ? t('comments.parentTarget', { account: escapeHTML(parent.author) }) : t('comments.otherTarget')}</div>`
    : ''
  return `<article class="offer-comment">
    <div class="comment-avatar">${escapeHTML(reply.author.slice(0, 1).toUpperCase())}</div>
    <div class="offer-comment-content">
      <header><a href="https://peakd.com/@${author}" target="_blank" rel="noopener noreferrer">@${author}</a><time>${timeAgo(reply.created)}</time></header>
      ${replyContext}
      <p>${escapeHTML(reply.body)}</p>
      <button type="button" class="comment-reply-button" data-reply-to="${escapeHTML(reply.id)}" aria-label="${t('comments.replyTo', { account: author })}">${t('comments.reply')}</button>
    </div>
  </article>`
}

function setReplyTarget(form, reply) {
  form.dataset.parentId = reply?.id || ''
  form.querySelector('.reply-target').hidden = !reply
  form.querySelector('.reply-target-name').textContent = reply ? '@' + reply.author : ''
  form.elements.reply.placeholder = reply ? t('comments.replyPlaceholder') : t('comments.placeholder')
  form.querySelector('[type="submit"]').setAttribute('aria-label', reply ? t('comments.publishReply') : t('comments.publishComment'))
}

function createReplyForm(offerId) {
  const form = document.createElement('form')
  form.id = 'reply-form'
  form.className = 'offer-reply-form'
  form.dataset.offerId = offerId
  form.innerHTML = `<div class="reply-target" hidden>
    <span>${t('comments.replyingTo')} <strong class="reply-target-name"></strong></span>
    <button type="button" class="comment-reply-button" data-cancel-reply>${t('comments.cancelReply')}</button>
  </div>
  <span class="comment-avatar current-comment-avatar" aria-hidden="true"></span>
  <textarea name="reply" rows="2" maxlength="1000" aria-label="${t('comments.commentLabel')}" placeholder="${t('comments.placeholder')}" required></textarea>
  <button type="submit" aria-label="${t('comments.publishComment')}">${icon('send', 17)}</button>
  <p class="form-error" id="reply-error" role="alert"></p>`
  form.addEventListener('submit', submitOfferReply)
  form.querySelector('[data-cancel-reply]').addEventListener('click', () => {
    setReplyTarget(form, null)
    form.elements.reply.focus()
  })
  return form
}

function renderRelatedOffers(discussion) {
  const store = discussion.offer.store
  const fromSameStore = (entry) => Number(Boolean(store && entry.offer.store === store))
  const related = offers
    .filter((entry) => entry.id !== discussion.id)
    .sort((a, b) => fromSameStore(b) - fromSameStore(a))
    .slice(0, 4)
  if (!related.length) return ''

  return `<section class="related-offers" aria-labelledby="related-offers-title">
    <div class="related-offers-heading">
      <h2 id="related-offers-title">${t('offer.otherOffers')}</h2>
      <a class="related-offers-feed" href="#deal-list">${t('offer.viewFeed')} ${icon('arrow', 16)}</a>
    </div>
    <ul class="related-offers-grid">
      ${related.map(({ id, offer }) => `<li>
        <a class="related-offer-card" href="${offerHref(id)}">
          ${renderOfferMedia(offer)}
          <div class="related-offer-info">
            <span class="store-mark">${escapeHTML(offer.store || t('offer.store'))}</span>
            <h3>${escapeHTML(offer.title || t('offer.community'))}</h3>
            ${renderOfferPrice(offer)}
          </div>
        </a>
      </li>`).join('')}
    </ul>
  </section>`
}

function renderOfferPage(discussion, commentError = '') {
  const page = document.querySelector('#offer-page')
  const existingForm = page.querySelector('#reply-form')
  const form = existingForm?.dataset.offerId === discussion.id ? existingForm : createReplyForm(discussion.id)
  const focusedField = form.contains(document.activeElement) ? document.activeElement : null
  const commentScrollTop = form === existingForm ? page.querySelector('.offer-comments-list').scrollTop : 0
  const commentsById = new Map(discussion.comments.map((reply) => [reply.id, reply]))
  const item = discussion.offer
  const store = findStore(item.store)
  const safeUrl = isSafeHttpUrl(item.affiliateUrl) ? escapeHTML(item.affiliateUrl) : ''
  const title = escapeHTML(item.title || t('offer.community'))
  const image = isSafeHttpUrl(item.image)
    ? '<img class="offer-hero-image" src="' + escapeHTML(item.image) + '" alt="' + t('offer.imageAlt', { title }) + '" referrerpolicy="no-referrer">'
    : '<div class="offer-hero-art ' + (store?.cls || '') + '" aria-hidden="true"><span class="art-symbol">' + escapeHTML(store?.mark || '%') + '</span><span class="art-label">' + escapeHTML(item.store || t('offer.storeArt')) + '</span></div>'
  const coupon = item.coupon ? '<button class="coupon-code detail-coupon" data-copy="' + escapeHTML(item.coupon) + '">' + icon('tag', 15) + ' <b>' + escapeHTML(item.coupon) + '</b><span>' + t('offer.copy') + '</span></button>' : ''
  const comments = discussion.comments.length
    ? discussion.comments.map((reply) => renderOfferComment(reply, commentsById.get(reply.parentId))).join('')
    : '<div class="comments-empty"><span class="empty-comment-icon">' + icon('message', 19) + '</span><b>' + t('comments.emptyTitle') + '</b><p>' + t('comments.emptyHelp') + '</p></div>'
  const commentState = offerCommentFetchState.get(discussion.id)
  const commentStatus = commentState === 'loading' || commentState === 'loading-more'
    ? '<small class="comment-chain-note">' + t('comments.loading') + '</small>'
    : commentState === 'error'
      ? '<button class="load-comments-button" data-retry-comments>' + (commentError ? t('comments.retryFailed') : t('comments.retry')) + '</button>'
      : offerCommentsHaveMore.get(discussion.id)
        ? '<button class="load-comments-button" data-more-comments>' + t('comments.loadOlder') + '</button>'
        : ''
  document.querySelector('#offer-page').innerHTML = `<div class="offer-page-top"><a href="#top" class="offer-back">${icon('arrow', 15)} ${t('offer.allOffers')}</a><span class="chain-live">${icon('check', 13)} ${t('offer.published')}</span></div><article class="offer-detail-card"><h1>${title}</h1><div class="offer-detail-grid"><section class="offer-product"><div class="offer-hero-media">${image}</div><div class="offer-product-meta"><div><span class="offer-kind-pill">${offerKindLabel(item.kind)}</span><span class="offer-time">${icon('clock', 14)} ${timeAgo(discussion.created)}</span></div><p class="offer-seller">${t('offer.soldBy')} <b class="store-mark ${store ? store.cls : ''}">${escapeHTML(item.store || t('offer.store'))}</b><span class="seller-check">${icon('check', 12)}</span><span class="seller-by">${t('offer.sellerBy')} <a href="https://peakd.com/@${escapeHTML(discussion.author)}" target="_blank" rel="noopener noreferrer">@${escapeHTML(discussion.author)}</a></span></p>${renderOfferPrice(item, 'offer-detail-price')}${coupon}<p class="offer-detail-description">${escapeHTML(item.description || t('offer.detailsMissing'))}</p><div class="offer-product-actions"><button class="vote-button ${currentAccount && discussion.votes[currentAccount] === 1 ? 'voted' : ''}" data-detail-vote>${icon('flame', 16)} ${voteCount(discussion)}</button><button class="share-button" data-detail-share aria-label="${t('offer.shareWhatsapp')}">${icon('whatsapp', 17)} ${t('offer.share')}</button>${safeUrl ? `<a class="store-cta" href="${safeUrl}" target="_blank" rel="sponsored nofollow noopener noreferrer">${t('offer.goToStore')} ${icon('arrow', 16)}</a>` : ''}</div></section><section class="offer-discussion"><div class="comments-heading"><div><h2>${t('comments.title')} <span>(${discussion.comments.length})</span></h2></div><span class="comments-chain">${icon('check', 13)} Hive</span></div><div class="offer-comments-list">${comments}</div>${commentStatus}<div data-reply-form-slot></div></section></div></article>${renderRelatedOffers(discussion)}<section class="offer-whatsapp-strip"><span class="whatsapp-symbol">${icon('whatsapp', 23)}</span><div><b>${t('offer.shareSectionTitle')}</b><p>${t('offer.shareSectionHelp')}</p></div><button class="whatsapp-cta" data-detail-share>${t('offer.share')} ${icon('arrow', 15)}</button></section>`

  page.querySelector('[data-reply-form-slot]').replaceWith(form)
  page.querySelector('.offer-comments-list').scrollTop = commentScrollTop
  form.querySelector('.current-comment-avatar').innerHTML = currentAccount
    ? escapeHTML(currentAccount.slice(0, 1).toUpperCase())
    : icon('user', 16)
  focusedField?.focus({ preventScroll: true })
  page.querySelectorAll('[data-reply-to]').forEach((button) => button.addEventListener('click', () => {
    if (form.querySelector('[type="submit"]').disabled) return
    setReplyTarget(form, commentsById.get(button.dataset.replyTo))
    form.elements.reply.focus()
  }))
  document.querySelector('[data-more-comments]')?.addEventListener('click', () => loadOfferComments(discussion.id, true))
  document.querySelector('[data-retry-comments]')?.addEventListener('click', () => { offerCommentFetchState.delete(discussion.id); loadOfferComments(discussion.id) })
  document.querySelector('[data-detail-vote]').addEventListener('click', async (event) => {
    if (!requireAccount()) return
    const button = event.currentTarget
    const value = discussion.votes[currentAccount] === 1 ? 0 : 1
    button.disabled = true
    try {
      await voteForOffer(currentAccount, discussion.id, value)
      addPendingOperation(currentAccount, { type: 'offer.vote', offerId: discussion.id, value })
      await loadOffers()
      showToast(value ? t('offer.votePublished') : t('offer.voteRemoved'))
    } catch (error) { showToast(error.message) }
    finally { button.disabled = false }
  })
  document.querySelectorAll('[data-detail-share]').forEach((button) => button.addEventListener('click', () => {
    const url = new URL(location.href)
    url.hash = offerHref(discussion.id).slice(1)
    window.open('https://wa.me/?text=' + encodeURIComponent(item.title + ' — ' + (item.price || '') + ' ' + url), '_blank', 'noopener,noreferrer')
  }))
  document.querySelectorAll('#offer-page [data-copy]').forEach((button) => button.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(button.dataset.copy); button.querySelector('span').textContent = t('toast.copied') }
    catch { showToast(t('toast.copyFailed', { code: button.dataset.copy })) }
  }))
}

async function submitOfferReply(event) {
  event.preventDefault()
  if (!requireAccount()) return
  const form = event.currentTarget
  const submit = form.querySelector('button[type="submit"]')
  if (submit.disabled) return
  const error = form.querySelector('#reply-error')
  const body = form.elements.reply.value.trim()
  if (!body) {
    error.textContent = t('comments.messageRequired')
    return
  }
  error.textContent = ''
  submit.disabled = true
  form.elements.reply.readOnly = true
  const cancel = form.querySelector('[data-cancel-reply]')
  cancel.disabled = true
  try {
    const { offerId, parentId = '' } = form.dataset
    const published = await publishReply(currentAccount, offerId, body, parentId)
    const { author, result, ...payload } = published
    addPendingOperation(author, payload)
    form.reset()
    setReplyTarget(form, null)
    renderOffers()
    const discussion = offers.find((entry) => entry.id === offerId)
    if (discussion && getRouteOfferId() === offerId) {
      renderOfferPage(discussion)
      const list = document.querySelector('.offer-comments-list')
      list.scrollTop = list.scrollHeight
    }
    showToast(parentId ? t('comments.replySent') : t('comments.commentSent'))
  } catch (replyError) { error.textContent = replyError.message }
  finally {
    submit.disabled = false
    form.elements.reply.readOnly = false
    cancel.disabled = false
  }
}

document.querySelectorAll('[data-tab]').forEach((button) => button.addEventListener('click', async () => {
  activeTab = button.dataset.tab
  document.querySelectorAll('[data-tab]').forEach((tab) => { const selected = tab === button; tab.classList.toggle('active', selected); tab.setAttribute('aria-selected', String(selected)) })
  if (['featured', 'recent', 'hot'].includes(activeTab)) await loadOffers()
  else renderOffers()
}))
document.querySelectorAll('[data-category]').forEach((button) => button.addEventListener('click', () => {
  activeCategory = activeCategory === button.dataset.category ? '' : button.dataset.category
  document.querySelectorAll('[data-category]').forEach((item) => { const selected = item.dataset.category === activeCategory; item.classList.toggle('is-active', selected); item.setAttribute('aria-pressed', String(selected)) })
  if (location.hash !== '#deal-list') location.hash = 'deal-list'
  renderOffers()
}))
document.querySelector('#store-filter').addEventListener('change', (event) => {
  activeStore = event.target.value
  renderOffers()
})
document.querySelectorAll('[data-view]').forEach((button) => button.addEventListener('click', () => {
  displayMode = button.dataset.view
  document.querySelectorAll('[data-view]').forEach((item) => item.setAttribute('aria-pressed', String(item === button)))
  document.querySelector('#offer-list').classList.toggle('grid-view', displayMode === 'grid')
}))
document.querySelectorAll('[data-quick-filter]').forEach((button) => button.addEventListener('click', () => {
  activeTab = button.dataset.quickFilter
  if (mainNav.classList.contains('menu-open')) mobileMenu.click()
  document.querySelectorAll('[data-tab]').forEach((tab) => { const selected = tab.dataset.tab === activeTab; tab.classList.toggle('active', selected); tab.setAttribute('aria-selected', String(selected)) })
  if (location.hash !== '#deal-list') location.hash = 'deal-list'
  renderOffers()
}))
document.querySelectorAll('[data-focus-store]').forEach((button) => button.addEventListener('click', () => {
  if (mainNav.classList.contains('menu-open')) mobileMenu.click()
  if (location.hash !== '#deal-list') location.hash = 'deal-list'
  document.querySelector('#store-filter').focus({ preventScroll: true })
  document.querySelector('#store-filter').scrollIntoView({ block: 'center', behavior: 'smooth' })
}))
document.querySelector('#search-input').addEventListener('input', (event) => {
  searchTerm = event.target.value.trim().toLowerCase()
  renderOffers()
  if (getRouteOfferId()) location.hash = 'deal-list'
})
document.querySelector('#refresh-button').addEventListener('click', loadOffers)
document.querySelector('#load-more').addEventListener('click', loadOlderOperations)
document.querySelector('#post-button').addEventListener('click', () => { if (requireAccount()) document.querySelector('#publish-dialog').showModal() })
document.querySelector('#join-button').addEventListener('click', () => currentAccount ? (signOutFromHive(), currentAccount = '', setAccountUI(), renderCurrentRoute(), showToast(t('login.disconnected'))) : openLogin())
document.querySelector('#profile-button').addEventListener('click', () => currentAccount ? (signOutFromHive(), currentAccount = '', setAccountUI(), renderCurrentRoute(), showToast(t('login.disconnected'))) : openLogin())
const mobileMenu = document.querySelector('.mobile-menu')
const mainNav = document.querySelector('.main-nav')
function setMobileMenuOpen(expanded) {
  mainNav.classList.toggle('menu-open', expanded)
  mobileMenu.setAttribute('aria-expanded', String(expanded))
  mobileMenu.setAttribute('aria-label', expanded ? t('navigation.closeMenu') : t('navigation.openMenu'))
}
mobileMenu.addEventListener('click', () => setMobileMenuOpen(!mainNav.classList.contains('menu-open')))
document.addEventListener('click', (event) => {
  if (mainNav.classList.contains('menu-open') && !mainNav.contains(event.target) && !mobileMenu.contains(event.target)) setMobileMenuOpen(false)
})
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && mainNav.classList.contains('menu-open')) {
    setMobileMenuOpen(false)
    mobileMenu.focus()
  }
})
mainNav.querySelectorAll('a').forEach((link) => link.addEventListener('click', () => {
  if (mainNav.classList.contains('menu-open')) setMobileMenuOpen(false)
}))
document.querySelector('#share-site').addEventListener('click', () => window.open('https://wa.me/?text=' + encodeURIComponent(t('toast.shareSite', { url: location.href })), '_blank', 'noopener,noreferrer'))
document.querySelector('#language-button').addEventListener('click', () => setLocale(locale === 'en' ? 'pt-BR' : 'en'))
document.querySelectorAll('[data-close]').forEach((button) => button.addEventListener('click', () => document.querySelector('#' + button.dataset.close).close()))

document.querySelector('#login-form').addEventListener('submit', async (event) => {
  event.preventDefault()
  const form = event.currentTarget
  const submit = form.querySelector('button[type="submit"]')
  const error = document.querySelector('#login-error')
  error.textContent = ''
  if (!window.hive_keychain) {
    error.textContent = t('login.extensionUnavailable')
    return
  }
  submit.disabled = true
  submit.textContent = t('login.waiting')
  try {
    currentAccount = await signInWithKeychain(new FormData(form).get('username'))
    setAccountUI()
    document.querySelector('#login-dialog').close()
    renderCurrentRoute()
    showToast(t('login.connected', { account: currentAccount }))
  } catch (loginError) { error.textContent = loginError.message }
  finally { submit.disabled = false; submit.innerHTML = t('login.connect') + ' ' + icon('arrow', 16) }
})

const offerForm = document.querySelector('#offer-form')
function syncCustomStoreField() {
  const isOther = offerForm.elements.store.value === '__other__'
  document.querySelector('#custom-store-field').hidden = !isOther
  offerForm.elements.customStore.disabled = !isOther
  offerForm.elements.customStore.required = isOther
}
offerForm.elements.store.addEventListener('change', () => {
  syncCustomStoreField()
  if (!offerForm.elements.customStore.disabled) offerForm.elements.customStore.focus()
})

offerForm.addEventListener('submit', async (event) => {
  event.preventDefault()
  if (!requireAccount()) return
  const form = event.currentTarget
  const submit = form.querySelector('button[type="submit"]')
  const error = document.querySelector('#offer-error')
  error.textContent = ''
  const data = Object.fromEntries(new FormData(form).entries())
  if (!isSafeHttpUrl(data.affiliateUrl) || (data.image && !isSafeHttpUrl(data.image))) { error.textContent = t('publish.invalidUrl'); return }
  data.store = data.store === '__other__' ? String(data.customStore || '').trim() : data.store
  if (!data.store) { error.textContent = t('publish.storeRequired'); form.elements.customStore.focus(); return }
  delete data.customStore
  data.storeTag = findStore(data.store)?.tag || ''
  data.category = categories.some(({ name }) => name === data.category) ? data.category : categories.find(({ key }) => key === 'other')?.name || ''
  data.tags = String(data.tags || '').split(',').map((tag) => tag.trim()).filter(Boolean).slice(0, 5)
  submit.disabled = true
  submit.textContent = t('publish.waiting')
  try {
    const published = await publishOffer(currentAccount, data)
    addPendingOperation(currentAccount, { type: published.type, offerId: published.offerId, offer: published.offer })
    document.querySelector('#publish-dialog').close()
    form.reset()
    syncCustomStoreField()
    showToast(t('publish.sent'))
    await loadOffers()
  } catch (publishError) { error.textContent = publishError.message }
  finally { submit.disabled = false; submit.innerHTML = t('publish.submit') + ' ' + icon('arrow', 16) }
})

window.addEventListener('hashchange', () => {
  renderCurrentRoute()
  if (location.hash === '#top') window.scrollTo(0, 0)
  if (location.hash === '#deal-list') {
    document.getElementById(location.hash.slice(1)).scrollIntoView()
  }
})
window.addEventListener('keydown', (event) => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault()
    document.querySelector('#search-input').focus()
  }
})
setAccountUI()
loadOffers()
