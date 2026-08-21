import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '../..')
const distribution = JSON.parse(
  readFileSync(resolve(root, 'src/shared/orca-distribution.json'), 'utf8')
)
const compatibility = JSON.parse(
  readFileSync(resolve(root, 'src/shared/local-build-compatibility-contract.json'), 'utf8')
)

describe('Kastheco packaging identity', () => {
  it('keeps builder, updater metadata, and compatibility identity aligned', () => {
    const config = require('../electron-builder.config.cjs')

    expect(config.appId).toBe('co.kasthe.orca')
    expect(config.appId).toBe(distribution.appId)
    expect(compatibility.appId).toBe(distribution.appId)
    expect(config.publish).toMatchObject({ owner: 'kastheco', repo: 'orca' })
    expect(config.linux.maintainer).toBe('kastheco')
    expect(config.win.verifyUpdateCodeSignature).toBe(false)
    expect(config.win.signtoolOptions).toBeUndefined()
  })
})
