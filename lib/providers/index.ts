import "server-only"

import { elevenlabsProvider } from "./elevenlabs"
import { higgsfieldProvider } from "./higgsfield"
import { runwareProvider } from "./runware"
import type { GenerationProvider, ProviderId } from "./types"

const PROVIDERS: Record<ProviderId, GenerationProvider> = {
  higgsfield: higgsfieldProvider,
  runware: runwareProvider,
  elevenlabs: elevenlabsProvider,
}

/** The provider behind an id. Generations stored before providers existed are Higgsfield's. */
export function provider(id: ProviderId = "higgsfield"): GenerationProvider {
  return PROVIDERS[id]
}
