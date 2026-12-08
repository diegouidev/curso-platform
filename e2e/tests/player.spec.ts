import {
  driveEmbed,
  expect,
  lessonUrl,
  nativeVideo,
  openLesson,
  playerBox,
  seekVideo,
  test,
  videoReady,
  videoTime,
} from "./fixtures";

test("abre a aula pela página do curso, no player da plataforma", async ({ page, seed }) => {
  const s = await seed();

  await page.goto(`/courses/${s.course_id}`);
  await page.getByRole("button", { name: /Módulo 1 - Fundamentos/ }).click();
  await page.getByRole("link", { name: /01 - Introdução/ }).click();

  await expect(page).toHaveURL(lessonUrl(s, "01 - Introdução"));
  const id = s.lessons["01 - Introdução"];
  await expect(nativeVideo(page)).toHaveAttribute("src", `/api/lessons/${id}/video`);
  await videoReady(page);
  expect(await nativeVideo(page).evaluate((video: HTMLVideoElement) => video.duration)).toBe(30);
  await expect(driveEmbed(page)).toHaveCount(0);
  await expect(page.getByText("Aula 2 de 8")).toBeVisible();
  // The lesson list sits next to the video, never on top of it.
  const overlap = await page.evaluate(() => {
    const aside = document.querySelector("aside")!.getBoundingClientRect();
    const video = document.querySelector("[data-player]")!.getBoundingClientRect();
    return video.right > aside.left;
  });
  expect(overlap).toBe(false);
});

test("formato que o navegador não toca (.mkv) usa o embed oficial do Drive", async ({
  page,
  seed,
}) => {
  const s = await seed();
  await openLesson(page, s, "Aula 2");

  await expect(driveEmbed(page)).toHaveAttribute(
    "src",
    "https://drive.google.com/file/d/e2e-m2-aula2-video/preview",
  );
  await expect(nativeVideo(page)).toHaveCount(0);
  await expect(playerBox(page)).toHaveAttribute("data-player", "drive");
  // Not a fallback: nothing to retry.
  await expect(page.getByText(/não abriu no player da plataforma/)).toBeHidden();
});

test("vídeo que não abre no player da plataforma cai no Drive", async ({ page, seed }) => {
  const s = await seed();
  await openLesson(page, s, "Extras - Bônus"); // undecodable bytes in the fake Drive

  await expect(driveEmbed(page)).toBeVisible();
  await expect(page.getByText(/O vídeo não abriu no player da plataforma/)).toBeVisible();

  await page.getByRole("button", { name: "Tentar de novo" }).click();
  // It fails again: back to the Drive embed.
  await expect(driveEmbed(page)).toBeVisible();
  await expect(page.getByText(/O vídeo não abriu no player da plataforma/)).toBeVisible();
});

test("dá para trocar para o player do Drive e voltar", async ({ page, seed }) => {
  const s = await seed();
  await openLesson(page, s, "01 - Introdução");
  await videoReady(page);

  await page.getByRole("button", { name: "Usar o player do Drive" }).click();
  await expect(driveEmbed(page)).toBeVisible();
  await expect(page.getByText("Você está no player do Drive.")).toBeVisible();

  await page.getByRole("button", { name: "Voltar ao player da plataforma" }).click();
  await expect(nativeVideo(page)).toBeVisible();
  await videoReady(page);
});

test("atalhos do vídeo e velocidade lembrada", async ({ page, seed }) => {
  const s = await seed();
  await openLesson(page, s, "01 - Introdução");
  await videoReady(page);
  const paused = () => nativeVideo(page).evaluate((video: HTMLVideoElement) => video.paused);

  await page.keyboard.press("k");
  await expect.poll(paused).toBe(false);
  await page.keyboard.press("k");
  await expect.poll(paused).toBe(true);

  await seekVideo(page, 5);
  await page.keyboard.press("l");
  await expect.poll(() => videoTime(page)).toBeCloseTo(15, 0);
  await page.keyboard.press("j");
  await expect.poll(() => videoTime(page)).toBeCloseTo(5, 0);

  const speed = page.getByRole("button", { name: /^Velocidade/ });
  await expect(speed).toHaveText("1x");
  await speed.click();
  await expect(speed).toHaveText("1,25x");
  await page.keyboard.press(">");
  await expect(speed).toHaveText("1,5x");
  const rate = () => nativeVideo(page).evaluate((video: HTMLVideoElement) => video.playbackRate);
  expect(await rate()).toBe(1.5);

  // Remembered on this device, in every lesson.
  await page.keyboard.press("n");
  await expect(page.getByRole("heading", { level: 1, name: "02 - Variáveis" })).toBeVisible();
  await videoReady(page);
  await expect(page.getByRole("button", { name: /^Velocidade/ })).toHaveText("1,5x");
  expect(await rate()).toBe(1.5);
});

test("retoma de onde parou, com opção de recomeçar", async ({ page, seed }) => {
  const s = await seed();
  await openLesson(page, s, "01 - Introdução");
  await videoReady(page);

  await seekVideo(page, 12);
  // Pausing sends the position right away.
  const saved = page.waitForResponse(
    (r) => r.url().includes("/heartbeat") && r.request().postDataJSON()?.position === 12,
  );
  await page.keyboard.press("k");
  await page.keyboard.press("k");
  await saved;

  await page.reload();
  await videoReady(page);
  await expect(page.getByText("Retomado de 0:12")).toBeVisible();
  expect(await videoTime(page)).toBeCloseTo(12, 0);

  await page.getByRole("button", { name: "Recomeçar" }).click();
  expect(await videoTime(page)).toBe(0);
  await expect(page.getByText(/Retomado de/)).toBeHidden();
});

test("no fim do vídeo conta 5 s, conclui a aula e toca a próxima", async ({ page, seed }) => {
  const s = await seed();
  await openLesson(page, s, "01 - Introdução");
  await videoReady(page);

  await seekVideo(page, 29);
  await page.keyboard.press("k");
  const end = page.getByRole("region", { name: "Fim da aula" });
  await expect(end.getByText(/Próxima aula em \d s/)).toBeVisible();
  await expect(end.getByText("02 - Variáveis")).toBeVisible();
  await expect(end.getByText("Esta aula será marcada como concluída.")).toBeVisible();

  // The countdown runs out on its own.
  await expect(page).toHaveURL(lessonUrl(s, "02 - Variáveis"), { timeout: 10_000 });
  await expect(page.getByText("Aula concluída: 01 - Introdução")).toBeVisible();
  const outline = page.getByRole("navigation", { name: "Aulas do curso" });
  await expect(outline.getByRole("link", { name: /Concluída: 01 - Introdução/ })).toBeVisible();
  // The next video plays by itself; "?autoplay=1" is gone from the address.
  await videoReady(page);
  await expect
    .poll(() => nativeVideo(page).evaluate((video: HTMLVideoElement) => video.paused))
    .toBe(false);
});

test("no fim do vídeo dá para cancelar a contagem", async ({ page, seed }) => {
  const s = await seed();
  await openLesson(page, s, "01 - Introdução");
  await videoReady(page);

  await seekVideo(page, 29);
  await page.keyboard.press("k");
  const end = page.getByRole("region", { name: "Fim da aula" });
  await end.getByRole("button", { name: "Cancelar" }).click();

  await expect(end.getByRole("button", { name: "Concluir e continuar" })).toBeFocused();
  await page.waitForTimeout(6_000);
  await expect(page).toHaveURL(lessonUrl(s, "01 - Introdução"));

  await end.getByRole("button", { name: "Assistir de novo" }).click();
  await expect(end).toBeHidden();
  expect(await videoTime(page)).toBeLessThan(2);
});

test("com a preferência desligada o fim do vídeo só mostra os botões", async ({ page, seed }) => {
  const s = await seed();
  await page.goto("/settings");
  await page.getByRole("switch", { name: "Ao terminar o vídeo, seguir para a próxima aula" }).click();
  await expect(page.getByText("Preferência salva.")).toBeVisible();

  await openLesson(page, s, "01 - Introdução");
  await videoReady(page);
  await seekVideo(page, 29);
  await page.keyboard.press("k");

  const end = page.getByRole("region", { name: "Fim da aula" });
  await expect(end.getByRole("button", { name: "Concluir e continuar" })).toBeVisible();
  await expect(end.getByText(/Próxima aula em/)).toBeHidden();
  await end.getByRole("button", { name: "Fechar" }).click();
  await expect(end).toBeHidden();
});

test("conclui com M, desfaz e navega com N e P", async ({ page, seed }) => {
  const s = await seed();
  await openLesson(page, s, "01 - Introdução");

  await page.keyboard.press("m");
  await expect(page.getByText("Aula concluída")).toBeVisible();
  const done = page.getByRole("button", { name: "Concluída", exact: true });
  await expect(done).toHaveAttribute("aria-pressed", "true");

  await page.getByRole("button", { name: "Desfazer" }).click();
  await expect(page.getByRole("button", { name: "Marcar como concluída" })).toBeVisible();

  await page.getByRole("button", { name: "Marcar como concluída" }).click();
  await expect(done).toBeVisible();
  // After completing, "Próxima" becomes the primary action.
  await page.keyboard.press("n");
  await expect(page).toHaveURL(lessonUrl(s, "02 - Variáveis"));
  await expect(page.getByRole("heading", { level: 1, name: "02 - Variáveis" })).toBeVisible();

  await page.keyboard.press("p");
  await expect(page).toHaveURL(lessonUrl(s, "01 - Introdução"));

  // The outline marks the lesson as done and the course progress moved.
  const outline = page.getByRole("navigation", { name: "Aulas do curso" });
  await expect(outline.getByRole("link", { name: /Concluída: 01 - Introdução/ })).toBeVisible();
  await expect(outline.getByText("1/8")).toBeVisible();
});

test("modo foco esconde a lista de aulas (S)", async ({ page, seed }) => {
  const s = await seed();
  await openLesson(page, s, "02 - Variáveis");
  const outline = page.getByRole("navigation", { name: "Aulas do curso" });

  await expect(outline).toBeVisible();
  await page.keyboard.press("s");
  await expect(outline).toBeHidden();
  await expect(page.getByRole("button", { name: "Mostrar aulas" })).toBeVisible();
  // Remembered across lessons.
  await page.keyboard.press("n");
  await expect(page.getByRole("heading", { level: 1, name: "10 - Revisão" })).toBeVisible();
  await expect(outline).toBeHidden();
  await page.getByRole("button", { name: "Mostrar aulas" }).click();
  await expect(outline).toBeVisible();
});

test("anexo abre em visualização embutida", async ({ page, seed }) => {
  const s = await seed();
  await openLesson(page, s, "02 - Variáveis");

  await page.getByRole("button", { name: /02 - Variáveis.*visualizar/ }).click();
  const dialog = page.getByRole("dialog", { name: "02 - Variáveis" });
  await expect(dialog.locator("iframe")).toHaveAttribute(
    "src",
    "https://drive.google.com/file/d/e2e-m1-vars-pdf-01/preview",
  );
  await expect(dialog.getByRole("link", { name: /Abrir em nova aba/ })).toHaveAttribute(
    "href",
    "https://drive.google.com/file/d/e2e-m1-vars-pdf-01/view",
  );
});

test("sugere concluir depois de 90% da duração com a aba visível", async ({ page, seed }) => {
  const s = await seed();
  await page.clock.install();
  await openLesson(page, s, "01 - Introdução"); // 0:40 → 36 s

  await page.clock.runFor(20_000);
  await expect(page.getByText("Marcar como concluída?")).toBeHidden();
  await page.clock.runFor(20_000);
  await expect(page.getByText("Marcar como concluída?")).toBeVisible();

  await page.getByRole("button", { name: "Concluir" }).click();
  await expect(page.getByRole("button", { name: "Concluída", exact: true })).toBeVisible();
});

test("continuar de onde parei no dashboard", async ({ page, seed }) => {
  const s = await seed();
  await page.goto("/");
  const card = page.getByRole("region", { name: "00 - Boas-vindas" });
  await expect(card.getByText("Comece por aqui")).toBeVisible();

  // The "opened" ping (first heartbeat) is what "continue" is based on.
  const opened = page.waitForResponse((r) => r.url().includes("/heartbeat") && r.ok());
  await openLesson(page, s, "02 - Variáveis");
  await opened;
  await page.goto("/");
  const resume = page.getByRole("region", { name: "02 - Variáveis" });
  await expect(resume.getByText("Continuar assistindo")).toBeVisible();
  await resume.getByRole("link", { name: "Continuar" }).click();
  await expect(page).toHaveURL(lessonUrl(s, "02 - Variáveis"));
});

test("F alterna a tela cheia do player e o botão faz o mesmo", async ({ page, seed }) => {
  const s = await seed();
  await openLesson(page, s, "01 - Introdução");
  const box = playerBox(page);
  await expect(box).toHaveAttribute("data-fullscreen", "off");

  await page.keyboard.press("f");
  // Native fullscreen when the browser grants it, the CSS fallback otherwise.
  await expect(box).toHaveAttribute("data-fullscreen", /native|expanded/);
  const viewport = page.viewportSize()!;
  const rect = (await box.boundingBox())!;
  expect(Math.round(rect.width)).toBe(viewport.width);
  expect(Math.round(rect.height)).toBe(viewport.height);

  await page.keyboard.press("f");
  await expect(box).toHaveAttribute("data-fullscreen", "off");

  await page.getByRole("button", { name: "Tela cheia" }).click();
  await expect(box).toHaveAttribute("data-fullscreen", /native|expanded/);
  await page.getByRole("button", { name: "Sair da tela cheia" }).click();
  await expect(box).toHaveAttribute("data-fullscreen", "off");
});
