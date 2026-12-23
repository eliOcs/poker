import { expect } from "@playwright/test";

/** Await both Lit's canvas creation and the asynchronous sprite drawing. */
export async function waitForAvatars(page) {
  const avatars = page.locator("phg-avatar");
  await avatars.evaluateAll((elements) =>
    Promise.all(elements.map((avatar) => avatar.updateComplete)),
  );
  await expect(avatars.locator("canvas:not([data-rendered])")).toHaveCount(0);
}

/**
 * Await every animation that ends, such as a card's deal. Playwright skips
 * running animations to their end before a screenshot, yet under load a
 * capture has still shown dealt cards partway turned, unchanged across its
 * stability check. Infinite animations never finish; Playwright resets them.
 * A cancelled animation rejects its promise and has nothing left to show.
 */
export async function waitForAnimations(page) {
  await page.locator(":root").evaluate((root) =>
    Promise.allSettled(
      root
        .getAnimations({ subtree: true })
        .filter(
          (animation) =>
            animation.effect?.getComputedTiming().endTime !== Infinity,
        )
        .map((animation) => animation.finished),
    ),
  );
}
