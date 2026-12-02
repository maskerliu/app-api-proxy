import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { register } from 'node:module'

const DATA_DIR = mkdtempSync(path.join(os.tmpdir(), 'mock-seed-repro-'))
mkdirSync(path.join(DATA_DIR, 'biz_storage'), { recursive: true })
process.env.MOCK_MIGRATION_USER_DATA = DATA_DIR

register('data:text/javascript,' + encodeURIComponent(`
export function resolve(specifier, context, next) {
  if (specifier === 'electron') {
    return {
      url: 'data:text/javascript,' + encodeURIComponent('export const app={getPath:()=>process.env.MOCK_MIGRATION_USER_DATA};export default {app};'),
      shortCircuit: true
    }
  }
  return next(specifier, context)
}
`))

const { MockRepo } = await import('@main/repository/mock.repo')
const { importMockPack, previewMockPack } = await import('@main/service/mock.pack.service')

const repo = new MockRepo() as any
await repo.init()

const text = readFileSync(path.resolve('tools/mock-seed/all-scenarios.pack.json'), 'utf8')

const preview = await previewMockPack(repo, text, { mode: 'new' } as any)
console.log('== preview ==')
console.log('ruleCount', preview.ruleCount, 'recordCount', preview.recordCount, 'invalidCount', preview.invalidCount)
for (const i of preview.issues ?? []) {
  console.log('issue', JSON.stringify(i))
}

const result = await importMockPack(repo, text, { mode: 'new' } as any)
console.log('== import ==')
console.log('ruleIds', result.ruleIds.length, 'created', result.created.length,
  'updated', result.updated.length, 'skipped', result.skipped.length,
  'failed', result.failed.length, 'invalid', result.invalid.length, 'invalidTotal', result.invalidTotal,
  'nameCollided', result.nameCollided, 'partial', result.partial)
for (const f of result.failed ?? []) console.log('failed', JSON.stringify(f))
for (const s of result.skipped ?? []) console.log('skipped', JSON.stringify(s))
for (const i of result.invalid ?? []) console.log('invalid', JSON.stringify(i))

const rules = await repo.listRules()
console.log('== rules in db ==')
for (const r of rules) {
  let n = 0
  await repo.iterateRecords(r._id, () => { n++ })
  console.log(r.name, '->', n, 'records')
}
