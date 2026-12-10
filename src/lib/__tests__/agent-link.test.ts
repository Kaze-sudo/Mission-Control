import { describe, expect, it } from 'vitest'
import { agentRegistryHref } from '@/lib/agent-link'

describe('agentRegistryHref', () => {
  it('links an agent identity to the registry search', () => {
    expect(agentRegistryHref('Aegis')).toBe('/agents?agent=Aegis')
  })

  it('encodes names with spaces and reserved characters', () => {
    expect(agentRegistryHref('Forge Prime')).toBe('/agents?agent=Forge%20Prime')
    expect(agentRegistryHref('a&b=c')).toBe('/agents?agent=a%26b%3Dc')
  })
})
