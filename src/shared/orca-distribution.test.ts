import { describe, expect, it } from 'vitest'
import {
  ORCA_APP_ID,
  ORCA_DISTRIBUTION_OWNER,
  ORCA_RELEASE_REPOSITORY,
  ORCA_REPOSITORY_URL
} from './orca-distribution'

describe('Orca distribution identity', () => {
  it('keeps runtime, packaging, updates, and local-build compatibility on Kastheco', () => {
    expect({
      owner: ORCA_DISTRIBUTION_OWNER,
      repository: ORCA_RELEASE_REPOSITORY,
      repositoryUrl: ORCA_REPOSITORY_URL,
      appId: ORCA_APP_ID
    }).toEqual({
      owner: 'kastheco',
      repository: 'kastheco/orca',
      repositoryUrl: 'https://github.com/kastheco/orca',
      appId: 'co.kasthe.orca'
    })
  })
})
