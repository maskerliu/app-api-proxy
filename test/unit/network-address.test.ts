import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { describe, it } from 'node:test'
import type { NetworkInterfaceInfo } from 'os'
import type { LocalIP } from '@shared/base.models'

// misc/utils → constants 引用 electron，单测环境用最小替身
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'electron') {
      return {
        url: 'data:text/javascript,export const app={getPath:()=>process.env.TMPDIR||"/tmp"};export const BrowserWindow={getAllWindows:()=>[]}',
        shortCircuit: true,
      }
    }
    return nextResolve(specifier, context)
  },
})

const { collectLocalIPs, localIPsSignature, resolveServerIp } = await import('@main/misc/utils')

function iface(address: string, family: 'IPv4' | 'IPv6' = 'IPv4'): NetworkInterfaceInfo {
  return {
    address,
    netmask: '255.255.255.0',
    family,
    mac: '00:11:22:33:44:55',
    internal: address.startsWith('127.'),
    cidr: `${address}/24`,
  } as NetworkInterfaceInfo
}

function localIp(name: string, address: string): LocalIP {
  return { name, address } as LocalIP
}

describe('collectLocalIPs', () => {
  it('有物理网卡时不再返回虚拟网卡', () => {
    const ips = collectLocalIPs({
      'WLAN': [iface('192.168.1.20')],
      'vEthernet (WSL)': [iface('172.28.96.1')],
      'veth0': [iface('172.17.0.1')],
    })
    assert.deepEqual(ips.map(it => it.name), ['WLAN'])
  })

  it('只有虚拟网卡时不过滤，否则设备一个地址都看不到', () => {
    const ips = collectLocalIPs({ 'vEthernet (Default Switch)': [iface('172.21.80.1')] })
    assert.deepEqual(ips.map(it => it.address), ['172.21.80.1'])
  })

  it('名称白名单、IPv4 与保留段的口径不变', () => {
    const ips = collectLocalIPs({
      'WLAN': [iface('192.168.1.20'), iface('fe80::1', 'IPv6')],
      'Loopback Pseudo-Interface 1': [iface('127.0.0.1')],
      'Bluetooth': [iface('192.168.1.30')],
      '以太网': [iface('192.168.99.5')],
    })
    assert.deepEqual(ips.map(it => it.address), ['192.168.1.20'])
  })
})

describe('resolveServerIp', () => {
  const ips = [localIp('WLAN', '192.168.1.20'), localIp('以太网', '10.0.0.5')]

  it('已选地址仍在列表里就沿用', () => {
    assert.equal(resolveServerIp('10.0.0.5', ips), '10.0.0.5')
  })

  it('已选地址失效时回到第一块可用网卡', () => {
    assert.equal(resolveServerIp('192.168.0.9', ips), '192.168.1.20')
  })

  it('没有可用网卡时回落 127.0.0.1', () => {
    assert.equal(resolveServerIp('192.168.1.20', []), '127.0.0.1')
  })
})

describe('localIPsSignature', () => {
  it('枚举顺序变化不算变化', () => {
    const a = [localIp('WLAN', '192.168.1.20'), localIp('以太网', '10.0.0.5')]
    assert.equal(localIPsSignature(a), localIPsSignature([a[1], a[0]]))
  })

  it('地址变化即变化', () => {
    assert.notEqual(
      localIPsSignature([localIp('WLAN', '192.168.1.20')]),
      localIPsSignature([localIp('WLAN', '192.168.1.21')]),
    )
  })
})
