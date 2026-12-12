'use strict'

// 渲染层测试的进程引导：先注册 .vue 加载钩子，再铺一套 jsdom 浏览器全局。
// 由 .build-scripts/test.ts 以 --import 方式加载，保证测试文件 import 组件前 window/document 已就位。

import { register } from 'node:module'
import { JSDOM } from 'jsdom'

register(new URL('../../.build-scripts/vue-sfc-hooks.mjs', import.meta.url))

const dom = new JSDOM('<!doctype html><html><body></body></html>', {
  url: 'http://localhost/',
  pretendToBeVisual: true,
})
const browser = dom.window

// 渲染层用 window.isWeb 区分 Web 版与 Electron 版，测试按 Web 版口径
browser.isWeb = true

function define(name, value) {
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value })
}

const globals = [
  'window', 'document', 'navigator', 'location', 'history', 'localStorage', 'sessionStorage',
  'HTMLElement', 'Element', 'Node', 'NodeList', 'SVGElement', 'DocumentFragment', 'Text', 'Comment',
  'Event', 'CustomEvent', 'UIEvent', 'MouseEvent', 'KeyboardEvent', 'FocusEvent', 'InputEvent',
  'MutationObserver', 'DOMRect', 'DOMParser', 'XMLSerializer', 'Blob', 'File', 'FileList', 'FormData',
]
for (const name of globals) {
  if (browser[name] != null) define(name, browser[name])
}

define('getComputedStyle', browser.getComputedStyle.bind(browser))
define('requestAnimationFrame', browser.requestAnimationFrame.bind(browser))
define('cancelAnimationFrame', browser.cancelAnimationFrame.bind(browser))
define('matchMedia', browser.matchMedia.bind(browser))

// jsdom 未实现 PointerEvent / ResizeObserver：前者退回 MouseEvent，后者给空实现，
// 只保证组件能挂载，尺寸回调不会真的触发
if (browser.PointerEvent == null) {
  class PointerEventStub extends browser.MouseEvent {}
  define('PointerEvent', PointerEventStub)
  browser.PointerEvent = PointerEventStub
}
if (browser.ResizeObserver == null) {
  class ResizeObserverStub {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  define('ResizeObserver', ResizeObserverStub)
  browser.ResizeObserver = ResizeObserverStub
}
