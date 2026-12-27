import AxeBuilder from "@axe-core/playwright";

import { expect, test } from "./fixtures";

test("importa um pacote: cada subpasta vira um curso, numa página do pacote", async ({
  page,
  seed,
}) => {
  const s = await seed({ course: false });
  await page.goto("/");

  await page.getByRole("button", { name: "Importar curso" }).click();
  const dialog = page.getByRole("dialog", { name: "Importar do Google Drive" });
  await dialog.getByRole("radio", { name: "Pacote de cursos" }).click();
  await dialog.getByLabel("Link da pasta do pacote no Google Drive").fill(s.bundle_link);
  await dialog.getByRole("button", { name: "Importar pacote" }).click();

  // Straight to the bundle page; the courses are imported one after another meanwhile.
  await expect(page).toHaveURL(/\/bundles\/\d+$/);
  await expect(page.getByRole("heading", { level: 1, name: "Pacote E2E - Escola" })).toBeVisible();
  await expect(page.getByText("1 vídeo solto na pasta do pacote ficou de fora.")).toBeVisible();
  const first = page.getByRole("link", { name: /#1.*01 - Curso Um/ });
  const second = page.getByRole("link", { name: /#2.*02 - Curso Dois/ });
  await expect(first).toBeVisible();
  await expect(second).toBeVisible();
  await expect(first.getByText("2 aulas")).toBeVisible();
  await expect(second.getByText("1 aula", { exact: true })).toBeVisible();
  await expect(page.getByText(/Importando os cursos do pacote/)).toBeHidden();
  await expect(page.getByText("3 aulas", { exact: true })).toBeVisible();

  // Search inside the bundle, then the list view.
  await page.getByLabel("Buscar curso do pacote").fill("dois");
  await expect(second).toBeVisible();
  await expect(first).toBeHidden();
  await page.getByLabel("Buscar curso do pacote").fill("");
  await page.getByRole("radio", { name: "Lista" }).click();
  await expect(page.getByRole("listitem").filter({ hasText: "01 - Curso Um" })).toBeVisible();

  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(" | ")}`)).toEqual(
    [],
  );

  // Into a course and back to its bundle.
  await page.getByRole("link", { name: /02 - Curso Dois/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "02 - Curso Dois" })).toBeVisible();
  await page.getByRole("link", { name: "Pacote E2E - Escola" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Pacote E2E - Escola" })).toBeVisible();

  // The dashboard shows the bundle as one card, not its courses.
  await page.goto("/");
  const bundleCard = page.getByRole("link", { name: /Pacote E2E - Escola/ });
  await expect(bundleCard).toBeVisible();
  await expect(bundleCard.getByText("Pacote · 2 cursos")).toBeVisible();
  await expect(page.getByRole("link", { name: /^01 - Curso Um/ })).toHaveCount(0);
});

test("o mesmo pacote não é importado duas vezes", async ({ page, seed }) => {
  const s = await seed({ course: false });
  await page.goto("/");
  for (let attempt = 0; attempt < 2; attempt++) {
    await page.goto("/");
    await page.getByRole("button", { name: "Importar curso" }).click();
    const dialog = page.getByRole("dialog", { name: "Importar do Google Drive" });
    await dialog.getByRole("radio", { name: "Pacote de cursos" }).click();
    await dialog.getByLabel("Link da pasta do pacote no Google Drive").fill(s.bundle_link);
    await dialog.getByRole("button", { name: "Importar pacote" }).click();
    if (attempt === 0) {
      await expect(page).toHaveURL(/\/bundles\/\d+$/);
    } else {
      await expect(dialog.getByRole("alert")).toContainText("já foi importada como pacote");
      await dialog.getByRole("link", { name: "Abrir o pacote" }).click();
      await expect(page).toHaveURL(/\/bundles\/\d+$/);
    }
  }
});
