"""Courses that lost access to their Drive folder: flagged by syncs and by "Verificar agora",
cleared when the folder reads again, and announced once by the daily sync."""

import pytest
from django.core import mail
from django.utils import timezone

from apps.courses import autosync, jobs
from apps.courses.models import Course, ImportJob
from tests.fakes import FakeDrive
from tests.test_course_import import ROOT, build_course_tree, import_course, sync
from tests.test_course_relink import NEW_ROOT, copy_course, relink

pytestmark = pytest.mark.django_db


@pytest.fixture
def drive(fake_drive: FakeDrive) -> FakeDrive:
    build_course_tree(fake_drive)
    return fake_drive


@pytest.fixture
def imported(auth_client, google_connected, drive) -> Course:
    import_course(auth_client)
    return Course.objects.get()


def course_data(client, course: Course) -> dict:
    return client.get(f"/api/courses/{course.pk}").json()


def test_course_starts_with_access(auth_client, imported):
    assert course_data(auth_client, imported)["folder_access_lost_at"] is None
    listed = auth_client.get("/api/courses").json()[0]
    assert listed["folder_access_lost_at"] is None


@pytest.mark.parametrize("break_folder", ["removed", "unshared"])
def test_sync_flags_a_folder_that_no_longer_opens_and_clears_when_it_does(
    auth_client, imported, drive, break_folder
):
    if break_folder == "removed":
        saved = drive.items.pop(ROOT)
    else:
        drive.items[ROOT].forbidden = True

    job = sync(auth_client, imported).json()

    assert job["status"] == "error"
    lost_at = course_data(auth_client, imported)["folder_access_lost_at"]
    assert lost_at is not None

    # Another failed sync keeps the first date.
    sync(auth_client, imported)
    assert course_data(auth_client, imported)["folder_access_lost_at"] == lost_at

    if break_folder == "removed":
        drive.items[ROOT] = saved
    else:
        drive.items[ROOT].forbidden = False
    assert sync(auth_client, imported).json()["status"] == "success"
    assert course_data(auth_client, imported)["folder_access_lost_at"] is None


def test_other_sync_errors_do_not_flag_the_course(auth_client, imported, drive):
    drive.fail_next(429, "rateLimitExceeded", times=10)

    job = sync(auth_client, imported).json()

    assert job["error_code"] == "drive_rate_limited"
    imported.refresh_from_db()
    assert imported.folder_access_lost_at is None


def test_relink_clears_the_flag(auth_client, imported, drive):
    copy_course(drive)
    drive.remove(ROOT)
    sync(auth_client, imported)
    imported.refresh_from_db()
    assert imported.folder_access_lost_at is not None

    assert relink(auth_client, imported).json()["status"] == "success"

    imported.refresh_from_db()
    assert imported.drive_folder_id == NEW_ROOT
    assert imported.folder_access_lost_at is None


def test_a_relink_target_failing_does_not_flag_the_course(imported, drive):
    job = jobs.create_job(imported, ImportJob.Kind.RELINK, folder_id="gone0000000001")

    jobs.run_job(job.pk)

    job.refresh_from_db()
    assert job.error_code == "drive_not_found"
    imported.refresh_from_db()
    assert imported.folder_access_lost_at is None


# --- "Verificar agora" -------------------------------------------------------------------
def test_check_access_flags_and_clears_every_course(auth_client, imported, drive):
    drive.folder("other0000000001", "Outro curso")
    drive.file("other-video", "Aula.mp4", "other0000000001")
    other = Course.objects.get(
        pk=import_course(auth_client, "other0000000001").json()["course"]["id"]
    )
    Course.objects.filter(pk=other.pk).update(folder_access_lost_at=timezone.now())
    drive.items[ROOT].forbidden = True
    calls_before = len(drive.calls)

    response = auth_client.post("/api/courses/check-access")

    assert response.status_code == 200
    assert response.json() == {
        "checked": 2,
        "lost": [{"id": imported.pk, "title": "Curso de Python", "thumbnail_url": None}],
    }
    imported.refresh_from_db()
    other.refresh_from_db()
    assert imported.folder_access_lost_at is not None
    assert other.folder_access_lost_at is None  # opens again
    # A check reads only the course folders: no scan.
    assert [name for name, _ in drive.calls[calls_before:]] == ["files.get", "files.get"]


def test_check_access_reports_google_problems_instead_of_flagging(
    auth_client, imported, drive, google_connected
):
    google_connected.needs_reconnect = True
    google_connected.save()

    response = auth_client.post("/api/courses/check-access")

    assert response.status_code == 409
    assert response.json()["code"] == "google_reconnect_required"
    imported.refresh_from_db()
    assert imported.folder_access_lost_at is None


def test_check_access_stops_on_rate_limit_without_flagging(auth_client, imported, drive):
    drive.fail_next(429, "rateLimitExceeded", times=10)

    response = auth_client.post("/api/courses/check-access")

    assert response.status_code == 503
    imported.refresh_from_db()
    assert imported.folder_access_lost_at is None


# --- daily sync alert --------------------------------------------------------------------
@pytest.fixture
def email_channel(settings):
    settings.EMAIL_HOST = "smtp.example.com"
    settings.REMINDER_EMAIL_TO = "eu@example.com"
    settings.EMAIL_BACKEND = "django.core.mail.backends.locmem.EmailBackend"
    settings.FRONTEND_URL = "https://estudos.example.com"


def test_daily_sync_alerts_once_about_a_course_that_lost_access(imported, drive, email_channel):
    ImportJob.objects.update(created_at=timezone.now() - timezone.timedelta(days=2))
    drive.items[ROOT].forbidden = True

    result = autosync.run_auto_sync()

    assert result.endswith("1 com erro, 1 sem acesso à pasta (aviso enviado: email)")
    assert len(mail.outbox) == 1
    message = mail.outbox[0]
    assert message.subject == "Cursos sem acesso à pasta do Drive"
    assert f"- Curso de Python: https://estudos.example.com/courses/{imported.pk}" in message.body
    assert "Trocar pasta do Drive" in message.body

    # Still broken the next day: flagged already, no new alert.
    ImportJob.objects.update(created_at=timezone.now() - timezone.timedelta(days=2))
    assert autosync.run_auto_sync().endswith("1 com erro")
    assert len(mail.outbox) == 1


def test_daily_sync_without_channels_only_flags(imported, drive):
    ImportJob.objects.update(created_at=timezone.now() - timezone.timedelta(days=2))
    drive.items[ROOT].forbidden = True

    assert autosync.run_auto_sync().endswith("1 sem acesso à pasta")
    imported.refresh_from_db()
    assert imported.folder_access_lost_at is not None


def test_check_access_requires_login(imported):
    from rest_framework.test import APIClient

    assert APIClient().post("/api/courses/check-access").status_code == 401
