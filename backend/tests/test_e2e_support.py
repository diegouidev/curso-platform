import pytest
from django.test import override_settings

from apps.courses.models import Course, Lesson

pytestmark = pytest.mark.django_db


def test_e2e_routes_do_not_exist_outside_the_e2e_stack(api_client):
    assert api_client.post("/api/e2e/reset").status_code == 404


def test_e2e_reset_imports_the_fake_course(monkeypatch):
    from apps.e2e import seed
    from apps.e2e.drive import COURSE_FOLDER_ID, FAKE_DRIVE, LONG_TITLE

    monkeypatch.setattr("apps.drive.client.build_service", lambda credentials: FAKE_DRIVE)
    with override_settings(COURSE_IMPORT_ASYNC=False):
        course = seed.reset(with_course=True)

    assert course.drive_folder_id == COURSE_FOLDER_ID
    titles = list(
        Lesson.objects.filter(module__course=course)
        .order_by("module__order", "order")
        .values_list("title", flat=True)
    )
    assert titles == [
        "00 - Boas-vindas",
        "01 - Introdução",
        "02 - Variáveis",
        "10 - Revisão",
        "Aula 1",
        "Aula 2",
        LONG_TITLE,
        "Extras - Bônus",
    ]
    # Reset wipes user data but keeps the login and the Google account.
    seed.reset(with_course=False)
    assert not Course.objects.exists()


def test_e2e_videos_play_the_sample_and_mkv_uses_the_drive_embed(monkeypatch, auth_client):
    from apps.e2e import seed
    from apps.e2e.drive import FAKE_DRIVE, SAMPLE_VIDEO

    monkeypatch.setattr("apps.drive.client.build_service", lambda credentials: FAKE_DRIVE)
    monkeypatch.setattr("apps.drive.client.media_transport", FAKE_DRIVE.media)
    with override_settings(COURSE_IMPORT_ASYNC=False):
        course = seed.reset(with_course=True)
    lessons = {lesson.title: lesson for lesson in Lesson.objects.filter(module__course=course)}
    welcome, mkv = lessons["00 - Boas-vindas"], lessons["Aula 2"]

    response = auth_client.get(f"/api/lessons/{welcome.pk}/video", HTTP_RANGE="bytes=0-")

    assert response.status_code == 206
    assert response["Content-Type"] == "video/webm"
    assert b"".join(response.streaming_content) == SAMPLE_VIDEO  # smaller than one range
    assert auth_client.get(f"/api/lessons/{welcome.pk}").json()["stream_url"]
    assert auth_client.get(f"/api/lessons/{mkv.pk}").json()["stream_url"] is None


def test_e2e_lost_folder_and_its_copy(monkeypatch, auth_client):
    from apps.e2e import seed
    from apps.e2e.drive import COPY_LINK, DEAD_FOLDER_ID, FAKE_DRIVE

    monkeypatch.setattr("apps.drive.client.build_service", lambda credentials: FAKE_DRIVE)
    with override_settings(COURSE_IMPORT_ASYNC=False):
        course = seed.reset(with_course=True, folder_lost=True)
        course.refresh_from_db()
        assert course.drive_folder_id == DEAD_FOLDER_ID

        lost = auth_client.post("/api/courses/check-access").json()["lost"]
        assert [item["id"] for item in lost] == [course.pk]

        job = auth_client.post(
            f"/api/courses/{course.pk}/relink", {"folder": COPY_LINK}, format="json"
        ).json()

    assert job["status"] == "success", job
    assert job["stats"]["lessons_relinked"] == 8
    assert job["stats"]["lessons_created"] == job["stats"]["lessons_missing"] == 0
    course.refresh_from_db()
    assert course.folder_access_lost_at is None
