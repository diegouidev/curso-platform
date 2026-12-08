import { devices } from "@playwright/test";

import { expect, lessonUrl, nativeVideo, playerBox, test, videoReady, videoTime } from "./fixtures";

const noHorizontalScroll = () =>
  document.documentElement.scrollWidth <= document.documentElement.clientWidth;

test("no celular a lista de aulas vira gaveta e nada transborda", async ({ page, seed }) => {
  const s = await seed();

  for (const url of [
    "/",
    `/courses/${s.course_id}`,
    `/courses/${s.course_id}/organize`,
    `/courses/${s.course_id}/notebook`,
    "/review",
    "/marked",
    "/settings",
  ]) {
    await page.goto(url);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    // Late content (stats, the study calendar) must not widen the page either.
    await page.waitForLoadState("networkidle");
    expect(await page.evaluate(noHorizontalScroll), url).toBe(true);
  }

  // Long lesson titles end in an ellipsis inside the list; the duration stays visible.
  await page.goto(`/courses/${s.course_id}`);
  await page.getByRole("button", { name: /Módulo 2 - Prática/ }).click();
  const row = page.getByRole("link", { name: /Aula 3 - Um título bem longo/ });
  await row.scrollIntoViewIfNeeded();
  await expect(row.getByText("2:30")).toBeInViewport();
  const fits = await row.evaluate((link) => {
    const list = link.closest("ul")!.getBoundingClientRect();
    const title = link.querySelector<HTMLElement>(".truncate")!;
    return link.getBoundingClientRect().right <= list.right + 1 && title.scrollWidth > title.clientWidth;
  });
  expect(fits).toBe(true);

  await page.goto(lessonUrl(s, "01 - Introdução"));
  await expect(page.getByRole("heading", { level: 1, name: "01 - Introdução" })).toBeVisible();
  expect(await page.evaluate(noHorizontalScroll)).toBe(true);
  // No sidebar next to the video on a phone…
  await expect(page.getByRole("navigation", { name: "Aulas do curso" })).toBeHidden();

  // …the "Aulas" button opens it as a drawer, which closes after picking a lesson.
  await page.getByRole("button", { name: "Aulas" }).click();
  const drawer = page.getByRole("dialog", { name: "Aulas do curso" });
  await expect(drawer).toBeVisible();
  await drawer.getByRole("button", { name: /Módulo 2 - Prática/ }).click();
  await drawer.getByRole("link", { name: /Aula 1/ }).click();
  await expect(page).toHaveURL(lessonUrl(s, "Aula 1"));
  await expect(drawer).toBeHidden();
});

test("no celular o player da plataforma é 16:9 com botões grandes", async ({ page, seed }) => {
  const s = await seed();
  await page.goto(lessonUrl(s, "01 - Introdução"));
  const box = playerBox(page);
  await expect(box).toHaveAttribute("data-player", "native");

  const { width, height } = (await box.boundingBox())!;
  expect(Math.abs(height - width * 0.5625)).toBeLessThan(2);
  for (const name of [/^Velocidade/, "Tela cheia"]) {
    const button = page.getByRole("button", { name });
    expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  }
  await expect(page.getByText("Formato do player")).toBeHidden(); // only for the Drive embed
});

test("no celular o player do Drive deixa espaço para os controles dele", async ({ page, seed }) => {
  const s = await seed();
  await page.goto(lessonUrl(s, "Aula 2")); // .mkv: the Drive embed
  const box = page.locator('[data-fullscreen="off"]');
  await expect(box).toBeVisible();

  // The Drive mobile layout needs ~16:9 + 80px; the box gives 16:9 + 6rem (96px).
  const { width, height } = (await box.boundingBox())!;
  expect(height).toBeGreaterThanOrEqual(width * 0.5625 + 90);
  await expect(page.getByRole("button", { name: "Tela cheia" })).toBeInViewport();
});

test("tela cheia sem Fullscreen API (iPhone) expande o player sem recarregar o vídeo", async ({
  page,
  seed,
}) => {
  // iPhone Safari: no element fullscreen.
  await page.addInitScript(() => {
    Object.defineProperty(Document.prototype, "fullscreenEnabled", { get: () => false });
  });
  const s = await seed();
  await page.goto(lessonUrl(s, "Aula 2")); // the Drive embed (an iframe)
  const video = page.locator('iframe[title^="Vídeo:"]');
  await expect(video).toBeVisible();
  await video.evaluate((frame) => frame.setAttribute("data-same-element", "yes"));

  await page.getByRole("button", { name: "Tela cheia" }).click();

  const box = page.locator('[data-fullscreen="expanded"]');
  await expect(box).toBeVisible();
  const viewport = page.viewportSize()!;
  const rect = (await box.boundingBox())!;
  expect(Math.round(rect.x)).toBe(0);
  expect(Math.round(rect.y)).toBe(0);
  expect(Math.round(rect.width)).toBe(viewport.width);
  expect(Math.round(rect.height)).toBe(viewport.height);
  const exit = page.getByRole("button", { name: "Sair da tela cheia" });
  await expect(exit).toBeFocused();
  expect(await page.evaluate(() => document.documentElement.style.overflow)).toBe("hidden");
  // Same iframe element: the video was not reloaded.
  await expect(video).toHaveAttribute("data-same-element", "yes");

  await exit.click();

  await expect(page.locator('[data-fullscreen="off"]')).toBeVisible();
  await expect(page.getByRole("button", { name: "Tela cheia" })).toBeFocused();
  await expect(video).toHaveAttribute("data-same-element", "yes");
  expect(await page.evaluate(() => document.documentElement.style.overflow)).toBe("");
});

test("no celular a navegação fica numa barra de abas embaixo", async ({ page, seed }) => {
  await seed();
  await page.goto("/");
  const tabs = page.getByRole("navigation", { name: "Principal" });
  await expect(tabs).toBeVisible();
  const box = (await tabs.boundingBox())!;
  expect(box.y + box.height).toBeGreaterThanOrEqual(page.viewportSize()!.height - 1);

  await tabs.getByRole("link", { name: "Revisar" }).click();
  await expect(page).toHaveURL("/review");
  await expect(page.getByRole("heading", { level: 1, name: "Revisar" })).toBeVisible();
  await expect(tabs.getByRole("link", { name: "Revisar" })).toHaveAttribute("aria-current", "page");

  await tabs.getByRole("link", { name: "Marcadas" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Aulas marcadas" })).toBeVisible();
});

test.describe("iPhone (todo navegador no iOS é WebKit)", () => {
  const iphone = devices["iPhone 8 Plus"];
  test.use({ userAgent: iphone.userAgent, viewport: iphone.viewport });

  test("o player da plataforma usa a tela cheia do iOS e o toque duplo pula 10 s", async ({
    page,
    seed,
  }) => {
    // iPhone Safari: no element fullscreen, but the video's own (iOS player).
    await page.addInitScript(() => {
      Object.defineProperty(Document.prototype, "fullscreenEnabled", { get: () => false });
      Object.defineProperty(HTMLVideoElement.prototype, "webkitEnterFullscreen", {
        value() {
          (window as unknown as { iosFullscreen: boolean }).iosFullscreen = true;
        },
      });
    });
    const s = await seed();
    await page.goto(lessonUrl(s, "01 - Introdução"));
    await videoReady(page);

    await page.getByRole("button", { name: "Tela cheia" }).click();
    expect(
      await page.evaluate(() => (window as unknown as { iosFullscreen?: boolean }).iosFullscreen),
    ).toBe(true);
    await expect(playerBox(page)).toHaveAttribute("data-fullscreen", "off");

    const rect = (await nativeVideo(page).boundingBox())!;
    const y = rect.y + rect.height * 0.4;
    const right = rect.x + rect.width * 0.85;
    await page.touchscreen.tap(right, y);
    await page.touchscreen.tap(right, y);
    await expect.poll(() => videoTime(page)).toBeCloseTo(10, 0);
    const left = rect.x + rect.width * 0.15;
    await page.touchscreen.tap(left, y);
    await page.touchscreen.tap(left, y);
    await expect.poll(() => videoTime(page)).toBeCloseTo(0, 0);
  });

  test("o player do Drive começa em 16:9 e o formato escolhido fica salvo", async ({
    page,
    seed,
  }) => {
    const s = await seed();
    await page.goto(lessonUrl(s, "Aula 2")); // .mkv: the Drive embed
    const box = page.locator('[data-fullscreen="off"]');
    // On iOS the Drive <video> fills the iframe: a plain 16:9 box, no extra band.
    await expect(box).toHaveAttribute("data-shape", "wide");
    const { width, height } = (await box.boundingBox())!;
    expect(Math.abs(height - width * 0.5625)).toBeLessThan(2);
    await expect(page.getByText(/No iPhone, o botão de tela cheia do próprio vídeo/)).toBeVisible();

    await page.getByRole("radio", { name: /^Alto/ }).click();
    await expect(box).toHaveAttribute("data-shape", "tall");
    await page.reload();
    await expect(page.locator('[data-fullscreen="off"]')).toHaveAttribute("data-shape", "tall");
    await expect(page.getByRole("radio", { name: /^Alto/ })).toHaveAttribute("aria-checked", "true");
  });
});
