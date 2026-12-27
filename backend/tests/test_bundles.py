"""Bundles ("pacotes"): one Drive folder, one course per sub-folder (jobs run inline)."""

import io
from datetime import timedelta

import pytest
from django.core.files.uploadedfile import SimpleUploadedFile
from django.utils import timezone
from PIL import Image

from apps.courses import autosync, bundles
from apps.courses.models import Bundle, Course, ImportJob, Lesson, LessonProgress
from tests.fakes import FakeDrive

pytestmark = pytest.mark.django_db

BUNDLE = "bundle00000001"


@pytest.fixture
def drive(fake_drive: FakeDrive) -> FakeDrive:
    """
    Black 2026 - Escola/
      10 - Curso C/Módulo 1/Aula.mp4 (2:00)
      02 - Curso B/Aula 1.mp4 (1:00)
      01 - Curso A/Intro.mp4 (0:30)
      Solto.mp4, Leia.pdf          -> loose in the bundle folder: left out
    """
    fake_drive.folder(BUNDLE, "Black 2026 - Escola")
    c10 = fake_drive.folder("course-c-0001", "10 - Curso C", BUNDLE)
    module = fake_drive.folder("course-c-mod", "Módulo 1", c10)
    fake_drive.file("c-aula", "Aula.mp4", module, duration_ms=120_000)
    c2 = fake_drive.folder("course-b-0001", "02 - Curso B", BUNDLE)
    fake_drive.file("b-aula", "Aula 1.mp4", c2, duration_ms=60_000)
    c1 = fake_drive.folder("course-a-0001", "01 - Curso A", BUNDLE)
    fake_drive.file("a-intro", "Intro.mp4", c1, duration_ms=30_000)
    fake_drive.file("loose-video", "Solto.mp4", BUNDLE)
    fake_drive.file("loose-pdf", "Leia.pdf", BUNDLE, mime="application/pdf")
    return fake_drive


def import_bundle(client, folder=BUNDLE):
    return client.post("/api/bundles/import", {"folder": folder}, format="json")


def test_import_creates_one_course_per_sub_folder_and_imports_them(
    auth_client, google_connected, drive
):
    response = import_bundle(auth_client)

    assert response.status_code == 202
    data = response.json()
    assert (data["created"], data["attached"], data["loose_videos"]) == (3, 0, 1)
    assert data["duplicate_course_id"] is None
    bundle = data["bundle"]
    assert bundle["title"] == "Black 2026 - Escola"
    assert [c["title"] for c in bundle["courses"]] == [
        "01 - Curso A",
        "02 - Curso B",
        "10 - Curso C",
    ]
    assert [c["bundle_order"] for c in bundle["courses"]] == [0, 1, 2]
    assert (bundle["courses_count"], bundle["courses_imported"]) == (3, 3)
    assert bundle["progress"]["lessons_total"] == 3
    assert bundle["progress"]["duration_total_seconds"] == 210
    assert bundle["running"] is False
    course_c = Course.objects.get(drive_folder_id="course-c-0001")
    assert list(course_c.modules.values_list("title", flat=True)) == ["Módulo 1"]
    assert all(
        c["bundle"] == {"id": bundle["id"], "title": bundle["title"]} for c in bundle["courses"]
    )
    assert all(c["queued"] is False for c in bundle["courses"])


def test_folder_without_sub_folders_is_not_a_bundle(auth_client, google_connected, fake_drive):
    fake_drive.folder("flat00000000001", "Curso sem subpastas")
    fake_drive.file("only", "Aula.mp4", "flat00000000001")

    response = import_bundle(auth_client, "flat00000000001")

    assert response.status_code == 400
    assert response.json()["code"] == "bundle_without_courses"
    assert not Bundle.objects.exists()


def test_importing_the_same_bundle_twice_is_rejected(auth_client, google_connected, drive):
    first = import_bundle(auth_client).json()["bundle"]["id"]

    response = import_bundle(auth_client)

    assert response.status_code == 409
    assert response.json() == {
        "detail": "Esta pasta já foi importada como pacote.",
        "code": "bundle_exists",
        "bundle_id": first,
    }


def test_a_course_imported_before_is_attached_with_its_progress(
    auth_client, google_connected, drive
):
    auth_client.post("/api/courses/import", {"folder": "course-b-0001"}, format="json")
    course_b = Course.objects.get(drive_folder_id="course-b-0001")
    LessonProgress.objects.create(lesson=Lesson.objects.get(drive_file_id="b-aula"), completed=True)

    data = import_bundle(auth_client).json()

    assert (data["created"], data["attached"]) == (2, 1)
    assert Course.objects.filter(drive_folder_id="course-b-0001").count() == 1
    course_b.refresh_from_db()
    assert course_b.bundle_id == data["bundle"]["id"]
    assert data["bundle"]["progress"]["lessons_completed"] == 1


def test_bundle_imported_before_as_a_single_course_is_reported(
    auth_client, google_connected, drive
):
    auth_client.post("/api/courses/import", {"folder": BUNDLE}, format="json")
    monolith = Course.objects.get(drive_folder_id=BUNDLE)

    data = import_bundle(auth_client).json()

    assert data["duplicate_course_id"] == monolith.pk


def test_sync_turns_new_sub_folders_into_courses(auth_client, google_connected, drive):
    bundle_id = import_bundle(auth_client).json()["bundle"]["id"]
    new = drive.folder("course-d-0001", "03 - Curso D", BUNDLE)
    drive.file("d-aula", "Aula.mp4", new)
    drive.remove("course-a-0001")  # gone from the bundle folder: the course stays

    response = auth_client.post(f"/api/bundles/{bundle_id}/sync")

    assert response.status_code == 202
    titles = [c["title"] for c in response.json()["courses"]]
    assert titles == ["01 - Curso A", "02 - Curso B", "03 - Curso D", "10 - Curso C"]
    assert Lesson.objects.filter(drive_file_id="d-aula").exists()


def test_bundle_list_and_course_refs(auth_client, google_connected, drive):
    bundle_id = import_bundle(auth_client).json()["bundle"]["id"]
    Course.objects.create(title="Avulso", drive_folder_id="loose-course")

    listed = auth_client.get("/api/bundles").json()
    courses = {c["title"]: c["bundle"] for c in auth_client.get("/api/courses").json()}
    detail = auth_client.get(f"/api/courses/{Course.objects.get(title='01 - Curso A').pk}").json()

    assert [b["courses_count"] for b in listed] == [3]
    assert courses["Avulso"] is None
    assert courses["01 - Curso A"]["id"] == bundle_id
    assert detail["bundle"]["title"] == "Black 2026 - Escola"


def test_courses_wait_in_line_until_their_turn(google_connected, drive):
    from apps.drive.client import drive_client

    bundle = Bundle.objects.create(title="Pacote", drive_folder_id=BUNDLE)
    with drive_client() as (_, client):
        bundles.discover(bundle, client)
    course = Course.objects.get(drive_folder_id="course-a-0001")

    from apps.courses.queries import course_list_queryset
    from apps.courses.serializers import CourseSerializer

    data = CourseSerializer(course_list_queryset().get(pk=course.pk)).data
    assert data["queued"] is True
    assert data["latest_job"] is None

    bundles.run(bundle.pk, sync_existing=False)

    data = CourseSerializer(course_list_queryset().get(pk=course.pk)).data
    assert data["queued"] is False
    assert data["latest_job"]["status"] == "success"
    bundle.refresh_from_db()
    assert bundle.run_heartbeat_at is None


def test_a_second_run_is_refused_while_one_runs(google_connected, drive):
    bundle = Bundle.objects.create(
        title="Pacote", drive_folder_id=BUNDLE, run_heartbeat_at=timezone.now()
    )

    with pytest.raises(bundles.BundleRunning):
        bundles.start_run(bundle, sync_existing=True)

    Bundle.objects.filter(pk=bundle.pk).update(
        run_heartbeat_at=timezone.now() - timedelta(minutes=5)
    )
    bundle.refresh_from_db()
    assert bundles.is_running(bundle) is False  # a run that died long ago


def test_archiving_a_bundle_archives_its_courses(auth_client, google_connected, drive):
    bundle_id = import_bundle(auth_client).json()["bundle"]["id"]
    url = f"/api/bundles/{bundle_id}"

    archived = auth_client.patch(url, {"is_archived": True}, format="json").json()

    assert archived["is_archived"] is True
    assert all(c["is_archived"] for c in archived["courses"])
    back = auth_client.patch(url, {"is_archived": False}, format="json").json()
    assert not any(c["is_archived"] for c in back["courses"])


def test_title_description_and_cover(auth_client, google_connected, drive):
    bundle_id = import_bundle(auth_client).json()["bundle"]["id"]
    url = f"/api/bundles/{bundle_id}"

    renamed = auth_client.patch(
        url, {"title": "Minha escola", "description": "Tudo da escola"}, format="json"
    ).json()
    restored = auth_client.patch(url, {"title": ""}, format="json").json()
    image = io.BytesIO()
    Image.new("RGB", (2, 2), "red").save(image, "PNG")
    cover = SimpleUploadedFile("capa.png", image.getvalue(), content_type="image/png")
    with_cover = auth_client.put(f"{url}/thumbnail", {"file": cover}, format="multipart").json()

    assert (renamed["title"], renamed["description"]) == ("Minha escola", "Tudo da escola")
    assert (restored["title"], restored["title_is_custom"]) == ("Black 2026 - Escola", False)
    assert with_cover["thumbnail_url"].startswith("/api/media/thumbnails/bundle-")
    assert auth_client.delete(f"{url}/thumbnail").json()["thumbnail_url"] is None


def test_auto_sync_finds_new_courses_in_bundles(auth_client, google_connected, drive):
    import_bundle(auth_client)
    new = drive.folder("course-d-0001", "03 - Curso D", BUNDLE)
    drive.file("d-aula", "Aula.mp4", new)
    Bundle.objects.update(last_synced_at=timezone.now() - timedelta(days=2))
    ImportJob.objects.update(created_at=timezone.now() - timedelta(days=2))

    outcome = autosync.run_auto_sync()

    assert "1 curso(s) novo(s) em pacotes" in outcome
    assert Lesson.objects.filter(drive_file_id="d-aula").exists()
    assert Course.objects.get(drive_folder_id="course-d-0001").bundle.title == "Black 2026 - Escola"
