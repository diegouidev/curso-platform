import { expect, lessonUrl, test } from "./fixtures";

test("avisa do curso que perdeu o acesso à pasta e troca para o link novo sem perder o progresso", async ({
  page,
  seed,
}) => {
  const s = await seed({ lost: true });

  // Studied before the link died.
  await page.goto(lessonUrl(s, "01 - Introdução"));
  await page.getByRole("button", { name: "Marcar como concluída" }).click();
  await expect(page.getByText("Aula concluída", { exact: true })).toBeVisible();

  // Nothing flagged until someone looks: "Verificar agora" in Configurações.
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1, name: /Olá/ })).toBeVisible();
  await expect(page.getByText("Sem acesso à pasta")).toHaveCount(0);
  await page.goto("/settings");
  const card = page
    .locator('[data-slot="card"]')
    .filter({ hasText: "Acesso às pastas dos cursos" });
  await expect(card.getByText("Nenhum curso sem acesso à pasta.")).toBeVisible();
  await card.getByRole("button", { name: "Verificar agora" }).click();
  await expect(page.getByText("1 de 1 curso sem acesso à pasta.")).toBeVisible();
  await expect(card.getByRole("link", { name: "Curso E2E de Python" })).toBeVisible();

  // The dashboard says which course, and its card too.
  await page.goto("/");
  const notice = page.getByRole("region", {
    name: "1 curso perdeu o acesso à pasta do Drive",
  });
  await expect(notice).toBeVisible();
  await expect(page.getByText("Sem acesso à pasta", { exact: true })).toBeVisible();
  await notice.getByRole("link", { name: "Curso E2E de Python" }).click();

  // The course page offers the new link.
  const courseNotice = page.getByRole("region", {
    name: "A pasta deste curso no Drive não abre mais",
  });
  await expect(courseNotice).toBeVisible();
  await courseNotice.getByRole("button", { name: "Trocar pasta do Drive" }).click();
  const dialog = page.getByRole("dialog", { name: "Trocar pasta do Drive" });
  const link = dialog.getByLabel("Link da nova pasta");
  await link.fill("isso não é um link");
  await dialog.getByRole("button", { name: "Trocar pasta" }).click();
  await expect(dialog.getByRole("alert")).toContainText("Link inválido");

  await link.fill(s.course_copy_link);
  await dialog.getByRole("button", { name: "Trocar pasta" }).click();
  await expect(dialog.getByText("Pasta do curso trocada")).toBeVisible({
    timeout: 20_000,
  });
  await expect(
    dialog.getByText("8 aula(s) reconhecida(s) na pasta nova, com o progresso"),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "Fechar" }).click();

  await expect(courseNotice).toBeHidden();
  await expect(page.getByText("1 de 8 aulas")).toBeVisible();

  // The lesson kept its progress and plays from the new folder.
  await page.goto(lessonUrl(s, "01 - Introdução"));
  await expect(page.getByRole("button", { name: "Concluída", exact: true })).toBeVisible();
  await expect(page.locator('video[aria-label^="Vídeo:"]')).toBeVisible();

  await page.goto("/");
  await expect(notice).toBeHidden();
});

test("trocar a pasta pelo menu do curso: a mesma pasta só sincroniza", async ({ page, seed }) => {
  const s = await seed();

  await page.goto(`/courses/${s.course_id}`);
  await page.getByRole("button", { name: "Mais ações do curso" }).click();
  await page.getByRole("menuitem", { name: "Trocar pasta do Drive" }).click();
  const dialog = page.getByRole("dialog", { name: "Trocar pasta do Drive" });
  await expect(dialog.getByText("Curso E2E de Python")).toBeVisible(); // the current folder

  // The same folder is just a sync.
  await dialog.getByLabel("Link da nova pasta").fill(s.course_link);
  await dialog.getByRole("button", { name: "Trocar pasta" }).click();
  await expect(dialog.getByText("Sincronização concluída")).toBeVisible({
    timeout: 20_000,
  });
  await expect(dialog.getByText("Nenhuma mudança no Drive.")).toBeVisible();
});
