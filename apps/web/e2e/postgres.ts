import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** 本机桌面端安装包会把 PostgreSQL 放在按环境哈希命名的目录里；未显式配置时取第一个可用的发行版。 */
export function resolvePostgresBin(): string | undefined {
  if (process.env.XUNJIE_PRODUCT_POSTGRES_BIN) return process.env.XUNJIE_PRODUCT_POSTGRES_BIN
  const desktopResources = process.platform === 'win32'
    ? join(process.env.APPDATA ?? homedir(), 'XunJie', 'environments', 'desktop-resources')
    : join(homedir(), 'Library', 'Application Support', 'XunJie', 'environments', 'desktop-resources')
  if (!existsSync(desktopResources)) return undefined
  const pgCtl = process.platform === 'win32' ? 'pg_ctl.exe' : 'pg_ctl'
  // desktop-resources/<profile>/<环境哈希>/resources/postgres/bin；两段目录都按实际安装展开。
  const candidates: string[] = []
  for (const profile of readdirSync(desktopResources, { withFileTypes: true })) {
    if (!profile.isDirectory()) continue
    const profileRoot = join(desktopResources, profile.name)
    for (const environment of readdirSync(profileRoot, { withFileTypes: true })) {
      if (environment.isDirectory()) candidates.push(join(profileRoot, environment.name, 'resources', 'postgres', 'bin'))
    }
  }
  return candidates.find(candidate => existsSync(join(candidate, pgCtl)))
}

/** 运行时按主次版本校验自带的 PostgreSQL；写死版本会让升级发行版后的本机与 CI 无故整套失败。 */
export function resolvePostgresVersion(bin: string): string {
  const version = execFileSync(join(bin, process.platform === 'win32' ? 'postgres.exe' : 'postgres'), ['--version'], { encoding: 'utf8' })
  const matched = /\(PostgreSQL\) (\d+\.\d+)/.exec(version)?.[1]
  if (!matched) throw new Error(`读不出 PostgreSQL 版本：${bin}`)
  return matched
}
