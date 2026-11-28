import { expect, test } from "./fixtures"

import { dismissCookies, signIn, uniqueEmail } from "./helpers"

/**
 * Story flow against the local stack with the Runware mock (the AppHost
 * starts it). E2E users have the 200 sign-up credits: enough for a 5-second
 * draft (104), not for a 1080p final, which the unit tests cover.
 */
test("create a story, generate a draft, approve it and see the next shot go stale", async ({
  page,
}) => {
  await signIn(page, uniqueEmail("story"), "/stories")
  await dismissCookies(page)

  await page.getByRole("textbox", { name: "Title" }).fill("E2E story")
  await page.getByRole("button", { name: "New story" }).click()
  await expect(page).toHaveURL(/\/stories\/[a-f0-9]{24}$/)

  await page.getByRole("button", { name: "New" }).first().click()
  await page.getByRole("textbox", { name: "Name" }).fill("Ana")
  await page
    .getByRole("textbox", { name: "Description" })
    .fill("Psychologist, curly hair, terracotta cardigan.")
  await page.getByRole("button", { name: "Add character" }).click()
  await expect(
    page.getByRole("checkbox", { name: "Ana is in this story" })
  ).toBeChecked()

  await page.getByRole("button", { name: "Add the first shot" }).click()
  await page
    .getByRole("textbox", { name: "What happens" })
    .fill("@Ana sits at her desk and smiles with relief.")
  await page.getByRole("button", { name: "Ana", exact: true }).click()
  await page.getByRole("button", { name: "Save shot" }).click()
  await expect(
    page.getByRole("button", { name: /Generate draft · \d+/ })
  ).toBeVisible()

  // Two more shots, each continuing from the one before.
  const addShot = page.getByRole("button", { name: "Add shot" })
  await addShot.click()
  await expect(page.getByRole("button", { name: /Shot 2 · 5 s/ })).toBeVisible()
  await addShot.click()
  await expect(page.getByRole("button", { name: /Shot 3 · 5 s/ })).toBeVisible()
  await page.getByRole("button", { name: /Shot 1 · 5 s/ }).click()
  await expect(page.getByRole("heading", { name: "Shot 1" })).toBeVisible()

  await page.getByRole("button", { name: /Generate draft/ }).click()
  await expect(page.getByText("Generating")).toBeVisible()
  const approve = page.getByRole("button", { name: "Approve", exact: true })
  await expect(approve).toBeVisible({ timeout: 45_000 })
  await approve.click()
  await expect(page.getByText("Approved")).toBeVisible({ timeout: 20_000 })

  // Shot 2 continued from the old (empty) last frame, so it's now outdated.
  await expect(
    page.getByRole("button", { name: /Shot 2 · 5 s.*Outdated/ })
  ).toBeVisible()
})
