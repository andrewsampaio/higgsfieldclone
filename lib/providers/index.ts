import "server-only"

import { higgsfieldProvider } from "./higgsfield"
import type { GenerationProvider, ProviderId } from "./types"

const PROVIDERS: Record<ProviderId, GenerationProvider> = {
  higgsfield: higgsfieldProvider,
}

/** The provider behind an id. Generations stored before providers existed are Higgsfield's. */
export function provider(id: ProviderId = "higgsfield"): GenerationProvider {
  return PROVIDERS[id]
}
