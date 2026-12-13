'use strict'

import { spawnSync } from 'child_process'
import { globSync } from 'fs'
import minimist from 'minimist'
import path from 'path'
import { fileURLToPath, pathToFileURL } from 'url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const TSX_ARGS = ['--import', 'tsx']
const RENDERER_SETUP = pathToFileURL(path.join(ROOT, 'test/renderer/setup.mjs')).href

const targets: Record<string, string> = {
  clean: '常规单测（默认）',
  unit: '常规单测',
  renderer: '渲染层组件测试',
  bench: '性能基准',
  migration: 'v3 迁移回归',
  all: '单测 + 组件 + 迁移 + 基准',
}

function runNode(args: string[], label: string): number {
  console.log(`\n[test] ${label}`)
  const result = spawnSync(process.execPath, args, { cwd: ROOT, stdio: 'inherit', env: process.env })
  if (result.error != null) {
    console.error(result.error)
    return 1
  }
  return result.status ?? 1
}

function testFiles(pattern: string): string[] {
  return globSync(pattern, { cwd: ROOT }).map(file => path.resolve(ROOT, file)).sort()
}

function runUnit(): number {
  const files = [...testFiles('test/unit/**/*.test.ts'), ...testFiles('test/integration/**/*.test.ts')]
    .sort()
  if (files.length === 0) {
    console.error('[test] 未找到 test/unit 或 test/integration 下的用例')
    return 1
  }
  return runNode([...TSX_ARGS, '--test', ...files], `单测+集成 ${files.length} 个文件`)
}

// 组件测试需要 .vue 加载钩子与 jsdom 全局，单独起进程，避免污染常规单测
function runRenderer(): number {
  const files = testFiles('test/renderer/**/*.test.ts')
  if (files.length === 0) return 0
  return runNode([...TSX_ARGS, '--import', RENDERER_SETUP, '--test', ...files], `组件测试 ${files.length} 个文件`)
}

function runMigration(): number {
  const files = testFiles('test/migration/**/*.test.ts')
  if (files.length === 0) {
    console.error('[test] 未找到 test/migration/**/*.test.ts')
    return 1
  }
  return runNode([...TSX_ARGS, '--test', ...files], `迁移回归 ${files.length} 个文件`)
}

// 基准单独起进程：--expose-gc 必须在启动时生效；node 一次只执行一个入口文件，故逐个跑
function runBench(): number {
  const files = testFiles('test/bench/**/*.bench.ts')
  if (files.length === 0) {
    console.error('[test] 未找到 test/bench/**/*.bench.ts')
    return 1
  }
  for (const file of files) {
    if (runNode(['--expose-gc', ...TSX_ARGS, file], `基准 ${path.relative(ROOT, file)}`) !== 0) return 1
  }
  return 0
}

function main() {
  const argv = minimist(process.argv.slice(2), { string: ['target'] })
  const target = String(argv.target ?? 'clean')

  if (targets[target] == null && target !== 'all') {
    console.error(`[test] 未知 target: ${target}`)
    console.error(`[test] 可选: ${Object.keys(targets).join(', ')}`)
    process.exit(1)
  }

  let status = 0
  if (target === 'bench') {
    status = runBench()
  } else if (target === 'migration') {
    status = runMigration()
  } else if (target === 'renderer') {
    status = runRenderer()
  } else {
    status = runUnit()
    if (status === 0) status = runRenderer()
    if (status === 0 && target === 'all') status = runMigration()
    if (status === 0 && target === 'all') status = runBench()
  }

  console.log(status === 0 ? '\n[test] 全部通过' : '\n[test] 存在失败用例')
  process.exit(status)
}

main()