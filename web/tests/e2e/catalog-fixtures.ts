import type { Page } from "@playwright/test";

export async function showLocalFixtures(page: Page) {
  await page.route(/\/api\/chorus\/(?:v2\/(?:experiments\/)?)?catalog$/, async (route) => {
    const response = await route.fetch();
    const catalog = await response.json();
    for (const model of catalog.models) {
      if (model.provider === "ollama") delete model.hiddenFromPicker;
    }
    await route.fulfill({ response, json: catalog });
  });
}
