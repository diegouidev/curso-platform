import { test as base, expect, type Locator, type Page } from "@playwright/test";

export type Seed = {
  username: string;
  password: string;
  course_id: number | null;
  course_folder_id: string;
  course_link: string;
  bundle_link: string;
  /** The same course re-shared under a new link (new ids for everything). */
  course_copy_link: string;
  /** Lesson id by title (empty when the course wasn't imported). */
  lessons: Record<string, number>;
};

/** `lost`: the imported course's folder then "dies" (points to one that doesn't exist). */
type SeedOptions = { course?: boolean; login?: boolean; lost?: boolean };

const STUB_PLAYER = `<!doctype html><html><body style="margin:0;display:grid;place-items:center;
height:100vh;background:#111;color:#eee;font:16px sans-serif">Player do Drive (simulado)</body></html>`;

export const test = base.extend<{ seed: (options?: SeedOptions) => Promise<Seed> }>({
  page: async ({ page }, use) => {
    // No Google session here: the Drive embed and Docs previews are stubbed.
    for (const host of ["https://drive.google.com/**", "https://docs.google.com/**"]) {
      await page.route(host, (route) =>
        route.fulfill({ status: 200, contentType: "text/html", body: STUB_PLAYER }),
      );
    }
    await use(page);
  },

  /** Fresh backend state (optionally with the fake course imported) and a logged-in session. */
  seed: async ({ page }, use) => {
    await use(async ({ course = true, login = true, lost = false } = {}) => {
      const query = course ? `?course=1${lost ? "&lost=1" : ""}` : "";
      const reset = await page.request.post(`/api/e2e/reset${query}`);
      expect(reset.ok(), await reset.text()).toBeTruthy();
      const seed = (await reset.json()) as Seed;
      if (login) {
        // The browser context shares cookies with page.request: this sets the refresh cookie.
        const response = await page.request.post("/api/auth/login", {
          data: { username: seed.username, password: seed.password },
        });
        expect(response.ok()).toBeTruthy();
      }
      return seed;
    });
  },
});

export { expect };

export function lessonUrl(seed: Seed, title: string): string {
  const id = seed.lessons[title];
  if (id == null) throw new Error(`No lesson "${title}" in the E2E course`);
  return `/courses/${seed.course_id}/lessons/${id}`;
}

export async function openLesson(page: Page, seed: Seed, title: string): Promise<void> {
  await page.goto(lessonUrl(seed, title));
  await expect(page.getByRole("heading", { level: 1, name: title })).toBeVisible();
}

/** The app's own player (a <video> fed by the API). */
export function nativeVideo(page: Page): Locator {
  return page.locator('video[aria-label^="Vídeo:"]');
}

/** The official Drive embed (formats browsers don't play, or the fallback). */
export function driveEmbed(page: Page): Locator {
  return page.locator('iframe[title^="Vídeo:"]');
}

/** The player box (data-player="native" | "drive", data-fullscreen, data-shape). */
export function playerBox(page: Page): Locator {
  return page.locator("[data-player]");
}

/** Waits for the app's player to know the video (metadata loaded, start position applied). */
export async function videoReady(page: Page): Promise<void> {
  await expect
    .poll(() => nativeVideo(page).evaluate((video: HTMLVideoElement) => video.readyState))
    .toBeGreaterThanOrEqual(1);
}

export async function videoTime(page: Page): Promise<number> {
  return nativeVideo(page).evaluate((video: HTMLVideoElement) => video.currentTime);
}

/** Jumps the app's player to `seconds` (as dragging the progress bar would). */
export async function seekVideo(page: Page, seconds: number): Promise<void> {
  await nativeVideo(page).evaluate((video: HTMLVideoElement, to) => {
    video.currentTime = to;
  }, seconds);
}
