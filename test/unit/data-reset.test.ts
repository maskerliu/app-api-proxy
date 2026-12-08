import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'
import {
  clearAppDataFiles, hasDataClearMarker, markerPathOf, removeDataClearMarker, writeDataClearMarker,
} from '@main/misc/data.reset'

let root: string

function makeDir(relative: string): string {
  const target = path.join(root, relative)
  fs.mkdirSync(target, { recursive: true })
  return target
}

function writeFile(relative: string, content = 'x'): string {
  const target = path.join(root, relative)
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, content)
  return target
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'app-api-proxy-data-reset-'))
})

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true })
})

describe('data.reset · 清除所有数据', () => {
  it('删除业务目录与配置，保留更新包和导出文件', () => {
    for (const dir of ['biz_storage/Mock.Rules', 'mock_share', 'data', 'logs', 'crashDumps', 'update', 'exports']) {
      makeDir(dir)
    }
    writeFile('local.config.json')
    writeFile('local.config.json.bad')
    writeFile('biz_storage/Mock.Rules/CURRENT')
    writeFile('mock_share/credential.enc')
    writeFile('update/update.asar')
    writeFile('exports/backup.zip')

    const failed = clearAppDataFiles(root)

    assert.deepEqual(failed, [])
    for (const gone of ['biz_storage', 'mock_share', 'data', 'logs', 'local.config.json', 'local.config.json.bad']) {
      assert.equal(fs.existsSync(path.join(root, gone)), false, `${gone} 应被删除`)
    }
    assert.ok(fs.existsSync(path.join(root, 'update/update.asar')), '更新包应保留')
    assert.ok(fs.existsSync(path.join(root, 'exports/backup.zip')), '导出文件应保留')
    assert.ok(fs.statSync(path.join(root, 'crashDumps')).isDirectory(), 'crashDumps 应补建')
    assert.deepEqual(fs.readdirSync(path.join(root, 'crashDumps')), [])
  })

  it('同时清理用户目录之外的日志目录', () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'app-api-proxy-logs-'))
    try {
      writeFile('logs/app.log')
      fs.writeFileSync(path.join(outside, 'main.log'), 'x')

      const failed = clearAppDataFiles(root, outside)

      assert.deepEqual(failed, [])
      assert.equal(fs.existsSync(outside), false)
      assert.equal(fs.existsSync(path.join(root, 'logs')), false)
    } finally {
      fs.rmSync(outside, { recursive: true, force: true })
    }
  })

  it('重启标记可写、可读、可删', () => {
    assert.equal(hasDataClearMarker(root), false)
    writeDataClearMarker(root)
    assert.equal(hasDataClearMarker(root), true)
    assert.ok(fs.readFileSync(markerPathOf(root), 'utf-8').length > 0)
    removeDataClearMarker(root)
    assert.equal(hasDataClearMarker(root), false)
  })

  it('重复清理不抛错，仍补建空 crashDumps', () => {
    makeDir('crashDumps')
    writeFile('crashDumps/dump.dmp')

    assert.deepEqual(clearAppDataFiles(root), [])
    assert.deepEqual(clearAppDataFiles(root), [])
    assert.ok(fs.existsSync(path.join(root, 'crashDumps')))
    assert.deepEqual(fs.readdirSync(path.join(root, 'crashDumps')), [])
  })
})
