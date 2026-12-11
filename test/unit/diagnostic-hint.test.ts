import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { diagnosticHintOf } from '@shared/diagnostic.hints'

describe('诊断错误归类', () => {
  it('按原始错误文本归到可解释的类别', () => {
    assert.equal(diagnosticHintOf('dns timeout'), 'timeout')
    assert.equal(diagnosticHintOf('getaddrinfo ENOTFOUND api.test'), 'dnsNotFound')
    assert.equal(diagnosticHintOf('getaddrinfo EAI_AGAIN api.test'), 'dnsTemp')
    assert.equal(diagnosticHintOf('connect ECONNREFUSED 127.0.0.1:80'), 'refused')
    assert.equal(diagnosticHintOf('connect EHOSTUNREACH 10.0.0.1:443'), 'unreachable')
    assert.equal(diagnosticHintOf('read ECONNRESET'), 'reset')
    assert.equal(diagnosticHintOf('self-signed certificate'), 'certificate')
    assert.equal(diagnosticHintOf('write EPROTO wrong version number'), 'tls')
  })

  it('证书类优先于通用 SSL，未识别与空值回 unknown', () => {
    assert.equal(diagnosticHintOf('unable to verify the first certificate in SSL routines'), 'certificate')
    assert.equal(diagnosticHintOf('socket closed unexpectedly'), 'unknown')
    assert.equal(diagnosticHintOf(''), 'unknown')
    assert.equal(diagnosticHintOf(undefined), 'unknown')
  })
})
