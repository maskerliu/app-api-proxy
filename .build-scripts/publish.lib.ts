'use strict'

import crypto from 'crypto'
import fs from 'fs'
import path from 'path'

export interface VersionData {
  fullUpdate: boolean
  updateUrl: string
  message: string
  version: string
  sha512: string
  releaseDate: string
}

export interface ManifestCheck {
  version: string
  baseUrl: string
  name: string
}

// GitHub Release 的资产是扁平的（.../releases/download/<tag>/<文件名>），没有 build/ 下那两级目录；
// 局域网那种把 build 目录整个静态服务出去的用法照旧走相对路径。
export function toUrlPath(file: string, flatten: boolean, buildDir = 'build'): string {
  if (flatten) return encodeURIComponent(path.basename(file))
  return path.relative(buildDir, file)
    .split(path.sep)
    .map(encodeURIComponent)
    .join('/')
}

// 双清单（分平台 version-*.json 与 version.json）写完必须回读校验：
// 版本号、sha512、updateUrl 前缀任一处不一致，上传后客户端就会下错包或直接失败。
export function verifyVersionData(data: any, check: ManifestCheck): VersionData {
  const { version, baseUrl, name } = check
  if (data == null) throw new Error(`${name} 缺少 data`)
  if (data.version !== version) {
    throw new Error(`${name} 版本 ${data.version} 与 package.json 的 ${version} 不一致`)
  }
  if (typeof data.sha512 !== 'string' || data.sha512.length === 0) {
    throw new Error(`${name} 缺少 sha512`)
  }
  if (typeof data.updateUrl !== 'string' || !data.updateUrl.startsWith(`${baseUrl}/`)) {
    throw new Error(`${name} 的 updateUrl 不在 ${baseUrl} 下：${data.updateUrl}`)
  }
  return data as VersionData
}

export function sha512File(file: string): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const hash = crypto.createHash('sha512')
    fs.createReadStream(file)
      .on('data', (chunk: any) => hash.update(chunk))
      .on('end', () => resolve(hash.digest('base64')))
      .on('error', reject)
  })
}
