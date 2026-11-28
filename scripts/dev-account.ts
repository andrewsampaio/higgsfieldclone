/**
 * Local test account with access to everything: admin role, Ultra plan and a
 * full credit balance. Creates the user if it doesn't exist; each run resets
 * the balance. Sign in at /login with the address; the magic link is in the
 * dev mailbox (`/api/test/mailbox?to=<email>`) and the server log.
 *   pnpm dev:account [--email=admin@vireo.test] [--credits=10000]
 */
import "./load-env"

if (process.env.NODE_ENV === "production" || process.env.VERCEL_ENV)
  throw new Error("dev:account only runs against a local database.")

const { ObjectId } = await import("mongodb")
const { collections } = await import("../lib/db/collections")
const { grantCredits } = await import("../lib/billing/ledger")
const { closeMongoForTests } = await import("../lib/db/mongo")
const { normalizeEmail } = await import("../lib/auth/disposable")

const arg = (name: string) =>
  process.argv.find((value) => value.startsWith(`--${name}=`))?.split("=")[1]
const email = normalizeEmail(
  arg("email") ?? process.env.DEV_ACCOUNT_EMAIL ?? "admin@vireo.test"
)
const credits = Number(
  arg("credits") ?? process.env.DEV_ACCOUNT_CREDITS ?? 10_000
)
if (!Number.isInteger(credits) || credits < 0)
  throw new Error("--credits must be a whole number of credits.")

const { users } = await collections()
const existing = await users.findOne({ email })
const userId = existing?._id ?? new ObjectId()
if (existing) {
  await users.updateOne(
    { _id: userId },
    { $set: { role: "admin", plan: "ultra", planStatus: "active" } }
  )
} else {
  await users.insertOne({
    _id: userId,
    email,
    name: "Test admin",
    emailVerified: null,
    role: "admin",
    credits: { subscription: 0, topup: 0 },
    plan: "ultra",
    planStatus: "active",
    createdAt: new Date(),
  })
}
const { balance } = await grantCredits({
  userId,
  bucket: "topup",
  amount: credits,
  mode: "reset",
  reason: "admin_adjust",
  refType: "dev_account",
  refId: `${email}:${Date.now()}`,
  note: "Local test account balance",
})
console.log(
  `dev account: ${email} · admin · ultra · ${balance.topup + balance.subscription} credits${existing ? "" : " (created)"}`
)
await closeMongoForTests()
