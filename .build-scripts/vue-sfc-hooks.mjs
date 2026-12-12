'use strict'

// 组件测试用的 ESM 加载钩子：把 .vue 单文件组件编译成可被 node:test 直接 import 的模块。
// 只服务测试，构建链路仍走 webpack + vue-loader。

import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { compileScript, compileTemplate, parse } from '@vue/compiler-sfc'
import { transformSync } from 'esbuild'

const SFC_RE = /\.vue$/
const STYLE_RE = /\.(css|scss|sass|less|styl|stylus)$/i
const ASSET_RE = /\.(png|jpe?g|gif|svg|webp|woff2?|eot|ttf|otf|wasm|mp4|webm|ico)$/i
const EMPTY_STYLE = 'export default {}'
const EMPTY_ASSET = 'export default ""'

export async function load(url, context, nextLoad) {
  if (url.startsWith('file:')) {
    if (SFC_RE.test(url)) return { format: 'module', source: compileSfc(url), shortCircuit: true }
    if (STYLE_RE.test(url)) return { format: 'module', source: EMPTY_STYLE, shortCircuit: true }
    if (ASSET_RE.test(url)) return { format: 'module', source: EMPTY_ASSET, shortCircuit: true }
  }
  return nextLoad(url, context)
}

function compileSfc(url) {
  const filename = fileURLToPath(url)
  const source = readFileSync(filename, 'utf8')
  const id = createHash('sha256').update(filename).digest('hex').slice(0, 8)
  const scopeId = `data-v-${id}`
  const { descriptor, errors } = parse(source, { filename })
  if (errors.length > 0) {
    throw new SyntaxError(`[vue-test] ${filename} 解析失败：\n${errors.map(formatError).join('\n')}`)
  }

  let code
  if (descriptor.scriptSetup != null) {
    // 渲染函数直接内联进 setup，和 vue-loader 产物的执行形态一致
    code = compileScript(descriptor, {
      id,
      inlineTemplate: true,
      genDefaultAs: '__sfc_main',
      templateOptions: { compilerOptions: { scopeId } },
    }).content
  } else {
    // 兼容非 script setup 的写法：脚本与模板分别编译，再把 render 挂回组件对象
    const scriptCode = descriptor.script != null
      ? compileScript(descriptor, { id, genDefaultAs: '__sfc_main' }).content
      : 'const __sfc_main = {}'
    const renderCode = descriptor.template != null
      ? compileTemplate({ source: descriptor.template.content, filename, id, compilerOptions: { scopeId } }).code
      : ''
    code = `${scriptCode}\n${renderCode}\n__sfc_main.render = render`
  }

  code += `\n__sfc_main.__scopeId = ${JSON.stringify(scopeId)}\nexport default __sfc_main\n`

  const lang = descriptor.scriptSetup?.lang ?? descriptor.script?.lang ?? 'js'
  return transformSync(code, {
    loader: lang === 'ts' || lang === 'tsx' ? 'ts' : 'js',
    format: 'esm',
    target: 'node22',
    tsconfigRaw: { compilerOptions: { experimentalDecorators: true } },
    sourcefile: filename,
  }).code
}

function formatError(error) {
  if (typeof error === 'string') return error
  return `${error.message ?? error}（${error.loc?.start?.line ?? '?'}:${error.loc?.start?.column ?? '?'}）`
}
