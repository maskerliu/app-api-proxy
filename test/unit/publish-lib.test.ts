import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, describe, it } from 'node:test'
import { sha512File, toUrlPath, verifyVersionData } from '../../.build-scripts/publish.lib'

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'publish-lib-'))

after(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

const baseData = {
  fullUpdate: false,
  updateUrl: 'https://cdn.example.com/releases/res/app.gz',
  message: '有更新',
  version: '1.0.8',
  sha512: 'abc123',
  releaseDate: '2026-12-11T00:00:00.000Z',
}

const check = { version: '1.0.8', baseUrl: 'https://cdn.example.com/releases', name: 'version-win32-x64.json' }

describe('发布清单路径 toUrlPath', () => {
  it('默认保留 build 下的相对路径', () => {
    assert.equal(
      toUrlPath(path.join('build', '1.0.8', 'win-unpacked', 'resources', 'app.asar'), false),
      '1.0.8/win-unpacked/resources/app.asar',
    )
    assert.equal(
      toUrlPath(path.join('build', 'res', 'app-win32-x64-1.0.8.gz'), false),
      'res/app-win32-x64-1.0.8.gz',
    )
  })

  it('逐段编码空格与非 ASCII 文件名', () => {
    assert.equal(
      toUrlPath(path.join('build', 'res', 'app 中文.gz'), false),
      'res/app%20%E4%B8%AD%E6%96%87.gz',
    )
  })

  it('--flatten 只取编码后的文件名，不带目录', () => {
    assert.equal(
      toUrlPath(path.join('build', '1.0.8', 'win-unpacked', 'AppApiProxy.exe'), true),
      'AppApiProxy.exe',
    )
    assert.equal(
      toUrlPath(path.join('build', 'res', 'app x.gz'), true),
      'app%20x.gz',
    )
  })
})

describe('发布清单回读校验 verifyVersionData', () => {
  it('版本、sha512 与 updateUrl 前缀一致时原样返回', () => {
    assert.equal(verifyVersionData(baseData, check), baseData)
  })

  it('缺少 data 直接失败', () => {
    assert.throws(() => verifyVersionData(undefined, check), /version-win32-x64\.json 缺少 data/)
    assert.throws(() => verifyVersionData(null, check), /缺少 data/)
  })

  it('版本与 package.json 不一致直接失败', () => {
    assert.throws(
      () => verifyVersionData({ ...baseData, version: '1.0.7' }, check),
      /版本 1\.0\.7 与 package\.json 的 1\.0\.8 不一致/,
    )
  })

  it('sha512 缺失、为空或非字符串都失败', () => {
    assert.throws(() => verifyVersionData({ ...baseData, sha512: undefined }, check), /缺少 sha512/)
    assert.throws(() => verifyVersionData({ ...baseData, sha512: '' }, check), /缺少 sha512/)
    assert.throws(() => verifyVersionData({ ...baseData, sha512: 1 }, check), /缺少 sha512/)
  })

  it('updateUrl 必须在 baseUrl 之下且带分隔斜杠', () => {
    assert.throws(
      () => verifyVersionData({ ...baseData, updateUrl: 'https://other.example.com/app.gz' }, check),
      /updateUrl 不在 https:\/\/cdn\.example\.com\/releases 下/,
    )
    // 与 baseUrl 完全相同（没有 / 后缀）也算不合法
    assert.throws(
      () => verifyVersionData({ ...baseData, updateUrl: check.baseUrl }, check),
      /updateUrl 不在/,
    )
    assert.throws(() => verifyVersionData({ ...baseData, updateUrl: undefined }, check), /updateUrl 不在/)
  })
})

describe('发布包摘要 sha512File', () => {
  it('按文件内容计算 base64 摘要', async () => {
    const file = path.join(tmpDir, 'artifact.gz')
    const content = Buffer.from('发布包内容 with bytes 0123456789', 'utf8')
    fs.writeFileSync(file, content)
    const expected = crypto.createHash('sha512').update(content).digest('base64')
    assert.equal(await sha512File(file), expected)
  })

  it('空文件同样给出 sha512 空串摘要', async () => {
    const file = path.join(tmpDir, 'empty.gz')
    fs.writeFileSync(file, Buffer.alloc(0))
    assert.equal(await sha512File(file), crypto.createHash('sha512').digest('base64'))
  })

  it('文件不存在时 reject 而不是返回空摘要', async () => {
    await assert.rejects(sha512File(path.join(tmpDir, 'missing.gz')))
  })
})
