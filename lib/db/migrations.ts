import "server-only"

import type { Db } from "mongodb"

/**
 * One-off data migrations, run by `pnpm db:init` before indexes are ensured.
 * Each step is idempotent: a second run finds nothing to change.
 */
export async function migrate(database: Db): Promise<string[]> {
  const log: string[] = []

  // Providers: Higgsfield-only fields become provider-neutral.
  const generations = database.collection("generations")
  const renamed = await generations.updateMany(
    { hfRequestId: { $exists: true } },
    { $rename: { hfRequestId: "providerRequestId" } }
  )
  if (renamed.modifiedCount)
    log.push(
      `generations: ${renamed.modifiedCount} hfRequestId → providerRequestId`
    )
  const tagged = await generations.updateMany(
    { provider: { $exists: false } },
    { $set: { provider: "higgsfield" } }
  )
  if (tagged.modifiedCount)
    log.push(`generations: ${tagged.modifiedCount} tagged provider=higgsfield`)
  await dropIndexIfPresent(database, "generations", "hfRequestId_1", log)

  const names = new Set(
    (await database.listCollections({}, { nameOnly: true }).toArray()).map(
      (entry) => entry.name
    )
  )
  if (names.has("hf_webhook_events")) {
    if (names.has("provider_webhook_events")) {
      // Both exist only if the app ran before this migration: old events are
      // just duplicate-delivery records, so the old collection can go.
      await database.collection("hf_webhook_events").drop()
      log.push("hf_webhook_events: dropped (provider_webhook_events exists)")
    } else {
      await database
        .collection("hf_webhook_events")
        .updateMany({}, { $set: { provider: "higgsfield" } })
      await database
        .collection("hf_webhook_events")
        .rename("provider_webhook_events")
      await dropIndexIfPresent(
        database,
        "provider_webhook_events",
        "requestId_1_status_1",
        log
      )
      log.push("hf_webhook_events → provider_webhook_events")
    }
  }
  return log
}

async function dropIndexIfPresent(
  database: Db,
  collection: string,
  index: string,
  log: string[]
): Promise<void> {
  const existing = await database
    .collection(collection)
    .indexes()
    .catch(() => [])
  if (!existing.some((entry) => entry.name === index)) return
  await database.collection(collection).dropIndex(index)
  log.push(`${collection}: dropped index ${index}`)
}
