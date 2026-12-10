/**
 * Agent identity deep-linking (MC-11).
 *
 * Run and review rows show routing-agent / specialist names. Those identities
 * must be navigable to their Agent Registry entry, so the href is built here
 * once and every surface uses it. The registry seeds its search box from the
 * same `?agent=` parameter.
 */
export function agentRegistryHref(agentName: string): string {
  return `/agents?agent=${encodeURIComponent(agentName)}`
}
