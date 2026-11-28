import "server-only"

import { higgsfieldProvider } from "./higgsfield"
import { runwareProvider } from "./runware"
import type { GenerationProvider, ProviderId } from "./types"

const PROVIDERS: Record<ProviderId, GenerationProvider> = {
  higgsfield: higgsfieldProvider,
  runware: runwareProvider,
}

/** The provider behind an id. Generations stored before providers existed are Higgsfield's. */
export function provider(id: ProviderId = "higgsfield"): GenerationProvider {
  return PROVIDERS[id]
}
