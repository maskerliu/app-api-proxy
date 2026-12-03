import { createI18n } from 'vue-i18n'

import zhCN from './zh-CN'
import en from './en'
import type { LocaleMessages } from './zh-CN'

// 语言库；`satisfies` 保证新增语言时键集与中文基准一致
const messages = {
  'zh-CN': zhCN,
  'en': en
} satisfies Record<string, LocaleMessages>

const i18n = createI18n({
  legacy: false,
  locale: 'zh-CN',		//默认显示的语言 
  fallbackLocale: 'zh-CN',
  messages
})

const { t, tm } = i18n.global

export type { LocaleMessages }
export const $t = t
export const $tm = tm
export default i18n // 将i18n暴露出去，在main.js中引入挂载