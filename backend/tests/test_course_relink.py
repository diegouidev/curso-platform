"""Changing a course's Drive folder ("Trocar pasta do Drive") and the sync's matching of
videos that come back under a new id."""

import pytest
from django.utils import timezone
from rest_framework.test import APIClient

from apps.courses import jobs
from apps.courses.models import (
    Attachment,
    Course,
    ImportJob,
    Lesson,
    LessonProgress,
    Module,
)
from tests.fakes import SHORTCUT, FakeDrive, Item, http_error
from tests.test_course_import import ROOT, build_course_tree, import_course, lesson_titles, sync

pytestmark = pytest.mark.django_db

NEW_ROOT = "newroot000000001"


def copy_course(drive: FakeDrive, renames: dict[str, str] | None = None) -> None:
    """The course re-shared as a copy: same tree and names, new ids for everything inside
    ("new-<old id>"). Shortcuts to items inside the course point at their copies, others
    at the same targets."""
    renames = renames or {}
    new_id = {ROOT: NEW_ROOT}

    def copy_children(old_parent: str) -> None:
        for item in [i for i in drive.items.values() if i.parent == old_parent]:
            new_id[item.id] = f"new-{item.id}"
            name = renames.get(item.id, item.name)
            if item.mime_type == SHORTCUT:
                drive.shortcut(
                    new_id[item.id],
                    name,
                    new_id[old_parent],
                    target_id=new_id.get(item.target_id, item.target_id),
                    target_mime=item.target_mime,
                )
            else:
                drive.items[new_id[item.id]] = Item(
                    new_id[item.id],
                    name,
                    item.mime_type,
                    new_id[old_parent],
                    duration_ms=item.duration_ms,
                    modified="2026-12-01T09:00:00.000Z",
                )
                copy_children(item.id)

    drive.folder(NEW_ROOT, renames.get(ROOT, drive.items[ROOT].name))
    copy_children(ROOT)


def relink(client, course: Course, folder: str = NEW_ROOT):
    return client.post(f"/api/courses/{course.pk}/relink", {"folder": folder}, format="json")


@pytest.fixture
def drive(fake_drive: FakeDrive) -> FakeDrive:
    build_course_tree(fake_drive)
    return fake_drive


@pytest.fixture
def imported(auth_client, google_connected, drive) -> Course:
    import_course(auth_client)
    return Course.objects.get()


def study(lesson: Lesson, **progress) -> None:
    LessonProgress.objects.create(lesson=lesson, completed_at=timezone.now(), **progress)


# --- relink -------------------------------------------------------------------------------
def test_relink_to_a_copy_keeps_progress_notes_and_edits(auth_client, imported, drive):
    a2, intro = Lesson.objects.get(drive_file_id="a2"), Lesson.objects.get(drive_file_id="intro")
    study(a2, completed=True, starred=True, position_seconds=95)
    note = {"content": "P: o que é uma variável?\nR: um nome"}  # the API makes the card
    assert auth_client.put(f"/api/lessons/{a2.pk}/note", note, format="json").status_code == 200
    intro.title, intro.title_is_custom, intro.is_hidden = "Começo", True, True
    intro.save()
    mod2 = Module.objects.get(drive_folder_id="mod2")
    mod2.title, mod2.title_is_custom = "Avançado", True
    mod2.save()
    lessons_before = set(Lesson.objects.values_list("pk", flat=True))
    modules_before = set(Module.objects.values_list("pk", flat=True))
    copy_course(drive)
    drive.remove(ROOT)  # the old link died

    response = relink(auth_client, imported, f"https://drive.google.com/drive/folders/{NEW_ROOT}")

    assert response.status_code == 202, response.json()
    job = response.json()
    assert job["kind"] == "relink"
    assert job["status"] == "success", job
    stats = job["stats"]
    # Every video but the shortcut, whose target (outside the course) kept its id.
    assert stats["lessons_relinked"] == 7
    assert stats["lessons_created"] == stats["lessons_missing"] == stats["modules_created"] == 0
    assert stats["lessons_updated"] == stats["lessons_restored"] == 0

    imported.refresh_from_db()
    assert imported.drive_folder_id == NEW_ROOT
    assert set(Lesson.objects.values_list("pk", flat=True)) == lessons_before
    assert set(Module.objects.values_list("pk", flat=True)) == modules_before
    assert not Lesson.objects.filter(missing_in_drive=True).exists()
    assert not Module.objects.filter(missing_in_drive=True).exists()

    a2.refresh_from_db()
    assert a2.drive_file_id == "new-a2"
    assert a2.progress.completed and a2.progress.starred and a2.progress.position_seconds == 95
    assert a2.note.content.startswith("P: o que é uma variável?")
    assert a2.cards.count() == 1
    intro.refresh_from_db()
    assert (intro.drive_file_id, intro.title, intro.is_hidden) == ("new-intro", "Começo", True)
    mod2.refresh_from_db()
    assert (mod2.drive_folder_id, mod2.title) == ("new-mod2", "Avançado")
    assert Module.objects.get(title="Geral").drive_folder_id == NEW_ROOT
    assert lesson_titles(mod2) == ["Aula 1", "Aula 2", "Aula 10"]
    # Attachments hold no user data: they simply follow the new files.
    assert set(Attachment.objects.values_list("drive_file_id", flat=True)) == {
        "new-readme",
        "new-a2pdf",
        "new-slides",
    }
    assert Attachment.objects.get(drive_file_id="new-a2pdf").lesson == a2

    # Later syncs read the new folder, and nothing changes.
    again = sync(auth_client, imported).json()
    assert again["status"] == "success"
    assert again["stats"]["lessons_relinked"] == again["stats"]["lessons_created"] == 0


def test_relink_matches_lessons_of_a_renamed_module_folder(auth_client, imported, drive):
    a1 = Lesson.objects.get(drive_file_id="a1")
    study(a1, completed=True)
    old_mod2 = a1.module
    copy_course(drive, renames={"mod2": "02 - Avançado"})

    stats = relink(auth_client, imported).json()["stats"]

    assert stats["lessons_relinked"] == 7
    assert stats["lessons_created"] == 0
    assert stats["modules_created"] == 1
    a1.refresh_from_db()
    assert a1.drive_file_id == "new-a1"
    assert a1.progress.completed is True
    assert a1.module.title == "02 - Avançado"
    old_mod2.refresh_from_db()
    assert old_mod2.missing_in_drive is True
    assert not old_mod2.lessons.exists()


def test_relink_never_guesses_between_two_videos_with_the_same_name(auth_client, imported, drive):
    a1 = Lesson.objects.get(drive_file_id="a1")
    study(a1, completed=True)
    copy_course(drive)
    drive.file("new-a1-copy", "Aula 1.mp4", "new-mod2")  # two "Aula 1" in the new folder

    stats = relink(auth_client, imported).json()["stats"]

    assert stats["lessons_relinked"] == 6
    assert stats["lessons_created"] == 2
    assert stats["lessons_missing"] == 1
    a1.refresh_from_db()
    assert a1.drive_file_id == "a1" and a1.missing_in_drive is True
    assert a1.progress.completed is True  # still there, never deleted


def test_relink_scan_failure_leaves_the_course_untouched(auth_client, imported, drive):
    copy_course(drive)
    original_list = drive._list

    def failing_list(parent, token):
        if parent.startswith("new-"):
            raise http_error(429, "rateLimitExceeded")
        return original_list(parent, token)

    drive._list = failing_list

    job = relink(auth_client, imported).json()

    assert job["status"] == "error"
    assert job["error_code"] == "drive_rate_limited"
    imported.refresh_from_db()
    assert imported.drive_folder_id == ROOT
    assert set(Lesson.objects.values_list("drive_file_id", flat=True)) >= {"a1", "a2", "a10"}
    assert not Lesson.objects.filter(missing_in_drive=True).exists()


def test_relink_to_the_same_folder_is_a_sync(auth_client, imported, drive):
    job = relink(auth_client, imported, ROOT).json()

    assert job["kind"] == "sync"
    assert job["status"] == "success"


def test_relink_rejects_bad_links_and_folders(auth_client, imported, drive):
    invalid = relink(auth_client, imported, "https://example.com/pasta")
    assert invalid.status_code == 400
    assert "folder" in invalid.json()

    missing = relink(auth_client, imported, "1NoAccessFolderId000000")
    assert missing.status_code == 400
    assert missing.json()["code"] == "drive_not_found"

    drive.file("1VideoFileIdAAAAAAAAA", "video.mp4", ROOT)
    not_folder = relink(auth_client, imported, "1VideoFileIdAAAAAAAAA")
    assert not_folder.status_code == 400
    assert not_folder.json()["code"] == "drive_not_a_folder"

    imported.refresh_from_db()
    assert imported.drive_folder_id == ROOT
    assert not ImportJob.objects.filter(kind="relink").exists()


def test_relink_to_another_courses_folder_is_refused(auth_client, imported, drive):
    drive.folder("otherroot00000001", "Outro curso")
    drive.file("other-video", "Aula.mp4", "otherroot00000001")
    other = import_course(auth_client, "otherroot00000001").json()["course"]

    response = relink(auth_client, imported, "otherroot00000001")

    assert response.status_code == 409
    assert response.json() == {
        "detail": 'Esta pasta já é do curso "Outro curso".',
        "code": "course_exists",
        "course_id": other["id"],
    }


def test_relink_while_a_job_runs_is_refused(auth_client, imported, drive):
    copy_course(drive)
    ImportJob.objects.create(course=imported, kind="sync", status="running")

    response = relink(auth_client, imported)

    assert response.status_code == 409
    assert response.json()["code"] == "import_running"


def test_relink_job_fails_if_the_folder_became_another_course(imported, drive):
    copy_course(drive)
    job = jobs.create_job(imported, ImportJob.Kind.RELINK, folder_id=NEW_ROOT)
    Course.objects.create(drive_folder_id=NEW_ROOT, title="Importado no meio")

    jobs.run_job(job.pk)

    job.refresh_from_db()
    assert (job.status, job.error_code) == ("error", "course_exists")
    imported.refresh_from_db()
    assert imported.drive_folder_id == ROOT


def test_relink_requires_login(imported):
    assert relink(APIClient(), imported).status_code == 401


# --- the same matching in ordinary syncs ---------------------------------------------------
def test_sync_keeps_progress_of_a_video_uploaded_again(auth_client, imported, drive):
    a2 = Lesson.objects.get(drive_file_id="a2")
    study(a2, completed=True)
    drive.remove("a2")
    drive.file("a2-v2", "Aula 2.mp4", "mod2")

    stats = sync(auth_client, imported).json()["stats"]

    assert stats["lessons_relinked"] == 1
    assert stats["lessons_created"] == stats["lessons_missing"] == 0
    a2.refresh_from_db()
    assert a2.drive_file_id == "a2-v2"
    assert a2.progress.completed is True


def test_sync_does_not_pair_a_video_with_one_from_another_module(auth_client, imported, drive):
    """A video gone from a module that still exists is not taken for a same-named one
    elsewhere: that is a different lesson."""
    drive.remove("a1")
    drive.file("m1-a1", "Aula 1.mp4", "mod1")

    stats = sync(auth_client, imported).json()["stats"]

    assert stats["lessons_relinked"] == 0
    assert stats["lessons_created"] == stats["lessons_missing"] == 1
    assert Lesson.objects.get(drive_file_id="a1").missing_in_drive is True
