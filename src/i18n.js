import en from './locales/en.json'
import ptBR from './locales/pt-BR.json'

// Keep UI copy in locale JSON files. English is the default until the visitor chooses a locale.
export const messages = { en, 'pt-BR': ptBR }
export const availableLocales = Object.keys(messages)

function readLocale() {
  try {
    const saved = localStorage.getItem('cupom:locale')
    return availableLocales.includes(saved) ? saved : 'en'
  } catch {
    return 'en'
  }
}

export let locale = readLocale()

export function setLocale(language) {
  if (!availableLocales.includes(language)) throw new RangeError(`Unsupported locale: ${language}`)
  locale = language
  try { localStorage.setItem('cupom:locale', language) } catch { /* Locale still changes for this page session. */ }
  window.location.reload()
}

export function t(key, params = {}, language = locale) {
  const value = key.split('.').reduce((entry, part) => entry?.[part], messages[language])
  if (typeof value !== 'string') return key
  return value.replace(/\{([\w]+)\}/g, (_, name) => String(params[name] ?? `{${name}}`))
}
