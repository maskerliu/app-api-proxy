// 诊断失败原因到用户提示的映射：主进程只回原始错误文本，这里把它归成可解释的类别。
// 纯匹配、无副作用，渲染层与报告共用同一套分类，避免两处各写一份正则。
export type DiagnosticHintKind =
  | 'timeout' | 'dnsNotFound' | 'dnsTemp' | 'refused' | 'unreachable'
  | 'reset' | 'certificate' | 'tls' | 'unknown'

const RULES: Array<[RegExp, DiagnosticHintKind]> = [
  // 超时优先：各类探测都会把 timeout 原样作为 detail
  [/timeout|timed out/i, 'timeout'],
  [/EAI_AGAIN/i, 'dnsTemp'],
  [/ENOTFOUND|EAI_NONAME|getaddrinfo/i, 'dnsNotFound'],
  [/ECONNREFUSED/i, 'refused'],
  [/ENETUNREACH|EHOSTUNREACH|ENETDOWN/i, 'unreachable'],
  [/ECONNRESET|socket hang up/i, 'reset'],
  // 证书类要排在通用 TLS 之前，否则会被 SSL routines 抢先命中
  [/CERT|SELF_SIGNED|UNABLE_TO_VERIFY|self[- ]signed|certificate/i, 'certificate'],
  [/EPROTO|wrong version|SSL/i, 'tls'],
]

/** 按原始错误文本归类；识别不了时回 `unknown`，调用方给通用建议并保留原文 */
export function diagnosticHintOf(detail?: string): DiagnosticHintKind {
  const text = String(detail ?? '')
  for (const [pattern, kind] of RULES) {
    if (pattern.test(text)) return kind
  }
  return 'unknown'
}
