import { getModel } from "./catalog"
import { mapByPaths } from "./catalog/mappers"
import { validateMedia } from "./catalog/media-inputs"
import type {
  GenerationPlane,
  PlatformCall,
  PlatformRequest,
} from "./catalog/types"

/**
 * Validate a plane against the catalog and map it to the platform request.
 * Runs in the browser (to disable Generate with a reason) and again on the
 * server before any credit is debited — the server never trusts the client.
 */
export function toPlatform(plane: GenerationPlane): PlatformRequest {
  const model = getModel(plane.model)
  validateMedia(model, plane.media, plane.inputMode)
  const text = plane.prompt.text.trim()
  // A finalize reuses the draft's prompt.
  if (model.requirePrompt && !text && !plane.draft)
    throw new Error(`A prompt is required for ${model.label}.`)
  if (model.maxPromptLength && text.length > model.maxPromptLength)
    throw new Error(
      `${model.label} prompts are limited to ${model.maxPromptLength.toLocaleString("en-US")} characters.`
    )
  let call: PlatformCall
  if (model.toPlatform) call = model.toPlatform(plane)
  else if (model.paths) call = mapByPaths(plane, model.paths)
  else throw new Error(`No platform map for ${plane.model}`)
  return { provider: model.platform ?? "higgsfield", ...call }
}
