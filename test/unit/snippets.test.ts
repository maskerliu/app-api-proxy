import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { buildSnippets } from '@renderer/pages/onboarding/snippets'

const BASE = {
  proxyUrl: 'http://192.168.1.8:8360/_proxy',
  targetHost: 'https://api.example.com',
  uid: 'uid-123',
  path: '/v1/orders',
}

describe('buildSnippets 片段生成', () => {
  it('四种语言按固定顺序返回，标签与高亮模式一一对应', () => {
    const items = buildSnippets(BASE)
    assert.deepEqual(items.map(it => it.lang), ['curl', 'javascript', 'python', 'android'])
    assert.deepEqual(items.map(it => it.mode), ['sh', 'javascript', 'python', 'kotlin'])
    assert.deepEqual(items.map(it => it.label), ['cURL', 'JavaScript', 'Python', 'Android'])
  })

  it('代理地址与路径拼成完整 URL，两个自定义头都写进每种片段', () => {
    for (const item of buildSnippets(BASE)) {
      // Android 片段只带服务根地址，运行时再拼 /_proxy，整串由下一条用例单独覆盖
      if (item.lang !== 'android') {
        assert.ok(item.code.includes('http://192.168.1.8:8360/_proxy/v1/orders'), `${item.lang} 缺少完整代理地址`)
      }
      assert.ok(item.code.includes('x-mock-host'), `${item.lang} 缺少 x-mock-host`)
      assert.ok(item.code.includes('x-mock-uid'), `${item.lang} 缺少 x-mock-uid`)
      assert.ok(item.code.includes('https://api.example.com'), `${item.lang} 缺少真实服务地址`)
      assert.ok(item.code.includes('uid-123'), `${item.lang} 缺少本机 UID`)
    }
  })

  it('Android 片段只取服务根地址，运行时再拼 /_proxy 与原始路径', () => {
    const android = buildSnippets(BASE).find(it => it.lang === 'android')
    assert.ok(android != null)
    assert.ok(android.code.includes('private val server: String = "http://192.168.1.8:8360"'))
    assert.ok(android.code.includes('"/_proxy"'))
  })

  it('真实服务地址与 UID 为空时回落到占位值', () => {
    const items = buildSnippets({ ...BASE, targetHost: '', uid: '' })
    assert.ok(items.every(it => it.code.includes('https://api.example.com')))
    assert.ok(items.every(it => it.code.includes('<YOUR_UID>')))
  })

  it('单引号与反斜杠在 shell/JS 片段里被转义，不会提前结束字符串', () => {
    const items = buildSnippets({ ...BASE, uid: "it's\\uid" })
    const curl = items.find(it => it.lang === 'curl')
    const js = items.find(it => it.lang === 'javascript')
    assert.ok(curl != null && curl.code.includes("it\\'s\\\\uid"))
    assert.ok(js != null && js.code.includes("it\\'s\\\\uid"))
  })
})
