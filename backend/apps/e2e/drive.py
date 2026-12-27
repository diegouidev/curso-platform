"""The fake Google Drive served to the E2E stack: one course folder, read-only checks on.

Reuses tests.fakes.FakeDrive, which asserts on every call that only read endpoints with
the shared-drive parameters are used.
"""

from pathlib import Path

from tests.fakes import FakeDrive, Item

COURSE_FOLDER_ID = "E2E-course-root-0001"
COURSE_LINK = f"https://drive.google.com/drive/folders/{COURSE_FOLDER_ID}?usp=sharing"
ACCOUNT_EMAIL = "aluno.e2e@example.com"
# The same course re-shared under a new link ("Trocar pasta do Drive"): same tree and names,
# new ids for everything.
COPY_FOLDER_ID = "E2E-course-copy-0001"
COPY_LINK = f"https://drive.google.com/drive/folders/{COPY_FOLDER_ID}"
# A course folder that no longer exists (the link died).
DEAD_FOLDER_ID = "E2E-course-dead-0001"
# A bundle ("pacote"): a folder whose sub-folders are courses of the same school.
BUNDLE_FOLDER_ID = "E2E-bundle-root-0001"
BUNDLE_LINK = f"https://drive.google.com/drive/folders/{BUNDLE_FOLDER_ID}"
# What every video plays in the E2E stack: 30 s of VP9 test pattern, 256x144, no audio.
# WebM because Playwright's Chromium has no H.264. Made with:
#   ffmpeg -f lavfi -i testsrc=size=256x144:rate=10:duration=30 -c:v libvpx-vp9 -crf 55
#          -b:v 0 -g 10 -an -cues_to_front 1 sample.webm
SAMPLE_VIDEO = (Path(__file__).parent / "sample.webm").read_bytes()
# Bytes no browser can decode: the player must fall back to the Drive embed.
BROKEN_VIDEO = b"not a video " * 1024
# Exercises truncation (ellipsis) in narrow layouts.
LONG_TITLE = "Aula 3 - Um título bem longo para garantir que nomes enormes de aula são cortados com reticências"


def build_fake_drive() -> FakeDrive:
    """
    Curso E2E de Python/
      00 - Boas-vindas.mp4 (1:30)          -> "Geral"
      Leia-me.pdf                          -> attachment of "Geral"
      Módulo 1 - Fundamentos/
        01 - Introdução.mp4 (0:40)
        02 - Variáveis.mp4 (5:00) + 02 - Variáveis.pdf
        10 - Revisão.mp4 (2:00)
      Módulo 2 - Prática/
        Aula 1.mp4 (3:00), Aula 2.mkv (4:00), Aula 3 - <very long title>.mp4 (2:30)
        Extras/Extras - Bônus.mp4 (1:00)   -> section "Extras", lesson "Extras - Bônus"

    Every .mp4 plays SAMPLE_VIDEO in the app's player, except "Extras - Bônus" (undecodable:
    falls back to the Drive embed). "Aula 2" is .mkv: straight to the Drive embed.

    COPY_FOLDER_ID holds a copy of it all, with "copy-<id>" ids.
    """
    drive = FakeDrive(page_size=3, email=ACCOUNT_EMAIL)
    root = drive.folder(COURSE_FOLDER_ID, "Curso E2E de Python")
    drive.file("e2e-welcome-video", "00 - Boas-vindas.mp4", root, duration_ms=90_000)
    drive.file("e2e-readme-pdf-01", "Leia-me.pdf", root, mime="application/pdf")

    m1 = drive.folder("e2e-module-1-fund", "Módulo 1 - Fundamentos", root)
    drive.file("e2e-m1-intro-video", "01 - Introdução.mp4", m1, duration_ms=40_000)
    drive.file("e2e-m1-vars-video", "02 - Variáveis.mp4", m1, duration_ms=300_000)
    drive.file("e2e-m1-vars-pdf-01", "02 - Variáveis.pdf", m1, mime="application/pdf")
    drive.file("e2e-m1-review-video", "10 - Revisão.mp4", m1, duration_ms=120_000)

    m2 = drive.folder("e2e-module-2-prat", "Módulo 2 - Prática", root)
    drive.file("e2e-m2-aula1-video", "Aula 1.mp4", m2, duration_ms=180_000)
    drive.file("e2e-m2-aula2-video", "Aula 2.mkv", m2, mime="video/x-matroska", duration_ms=240_000)
    drive.file("e2e-m2-aula3-video", f"{LONG_TITLE}.mp4", m2, duration_ms=150_000)
    extras = drive.folder("e2e-m2-extras-dir", "Extras", m2)
    drive.file("e2e-m2-bonus-video", "Extras - Bônus.mp4", extras, duration_ms=60_000)
    for item in drive.items.values():
        if item.mime_type == "video/mp4":
            item.content, item.media_type = SAMPLE_VIDEO, "video/webm"
    drive.items["e2e-m2-bonus-video"].content = BROKEN_VIDEO
    drive.items["e2e-m2-bonus-video"].media_type = "video/mp4"
    _copy_tree(drive, COURSE_FOLDER_ID, COPY_FOLDER_ID)
    _bundle(drive)
    return drive


def _bundle(drive: FakeDrive) -> None:
    """
    Pacote E2E - Escola/
      02 - Curso Dois/Módulo A/Aula A1.mp4 (1:00)
      01 - Curso Um/Aula 1.mp4 (0:30), Aula 2.mp4 (0:45)
      Bônus solto.mp4                     -> loose in the bundle folder: left out
    """
    root = drive.folder(BUNDLE_FOLDER_ID, "Pacote E2E - Escola")
    two = drive.folder("e2e-bundle-course-2", "02 - Curso Dois", root)
    module = drive.folder("e2e-bundle-c2-mod-a", "Módulo A", two)
    drive.file("e2e-bundle-c2-a1", "Aula A1.mp4", module, duration_ms=60_000)
    one = drive.folder("e2e-bundle-course-1", "01 - Curso Um", root)
    drive.file("e2e-bundle-c1-a1", "Aula 1.mp4", one, duration_ms=30_000)
    drive.file("e2e-bundle-c1-a2", "Aula 2.mp4", one, duration_ms=45_000)
    drive.file("e2e-bundle-loose", "Bônus solto.mp4", root, duration_ms=10_000)
    for item_id in ("e2e-bundle-c2-a1", "e2e-bundle-c1-a1", "e2e-bundle-c1-a2", "e2e-bundle-loose"):
        drive.items[item_id].content = SAMPLE_VIDEO
        drive.items[item_id].media_type = "video/webm"


def _copy_tree(drive: FakeDrive, source: str, target: str) -> None:
    new_id = {source: target}
    for item in list(drive.items.values()):  # parents come before their children
        if item.parent in new_id:
            new_id[item.id] = f"copy-{item.id}"
            drive.items[new_id[item.id]] = Item(
                new_id[item.id],
                item.name,
                item.mime_type,
                new_id[item.parent],
                duration_ms=item.duration_ms,
                content=item.content,
                media_type=item.media_type,
            )
    drive.folder(target, drive.items[source].name)


# One instance per process: the tree never changes during a run.
FAKE_DRIVE = build_fake_drive()
