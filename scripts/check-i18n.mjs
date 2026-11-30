import fs from 'node:fs'
import path from 'node:path'

const localesDirectory = path.join(process.cwd(), 'src/locales')
const sourceFiles = ['src/main.js', 'src/hive.js']
const files = fs.readdirSync(localesDirectory).filter((file) => file.endsWith('.json'))
const catalogs = new Map(files.map((file) => [file.slice(0, -5), JSON.parse(fs.readFileSync(path.join(localesDirectory, file), 'utf8'))]))
const flatten = (value, prefix = '') => Object.entries(value).flatMap(([key, entry]) => {
  const id = prefix ? `${prefix}.${key}` : key
  return entry && typeof entry === 'object' && !Array.isArray(entry) ? flatten(entry, id) : [[id, entry]]
})
const referenceCatalog = Object.fromEntries(flatten(catalogs.get('pt-BR') || {}))
const errors = []

if (!catalogs.has('pt-BR')) errors.push('Missing required base locale: pt-BR.json')

for (const [language, catalog] of catalogs) {
  const messages = Object.fromEntries(flatten(catalog))
  for (const [key, template] of Object.entries(referenceCatalog)) {
    if (!(key in messages)) {
      errors.push(`${language}: missing key ${key}`)
      continue
    }
    if (typeof template !== 'string' || typeof messages[key] !== 'string') {
      errors.push(`${language}: ${key} must be a string`)
      continue
    }
    const placeholders = (text) => [...text.matchAll(/\{([\w]+)\}/g)].map((match) => match[1]).sort().join(',')
    if (placeholders(template) !== placeholders(messages[key])) errors.push(`${language}: interpolation mismatch in ${key}`)
  }
  for (const key of Object.keys(messages)) {
    if (!(key in referenceCatalog)) errors.push(`${language}: unexpected key ${key}`)
  }
}

const source = sourceFiles.map((file) => fs.readFileSync(path.join(process.cwd(), file), 'utf8')).join('\n')
const referenced = new Set([...source.matchAll(/\bt\(['"]([^'"]+)['"]/g)].map((match) => match[1]).filter((key) => !key.endsWith('.')))
for (const key of referenced) if (!(key in referenceCatalog)) errors.push(`Source references missing pt-BR key ${key}`)

if (errors.length) {
  console.error(errors.join('\n'))
  process.exitCode = 1
} else {
  console.log(`Checked ${catalogs.size} locale(s), ${Object.keys(referenceCatalog).length} message keys, and ${referenced.size} source references.`)
}
