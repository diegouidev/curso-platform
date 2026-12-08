"""The app's own video player: byte ranges streamed from the Drive, resume position."""

import pytest
from django.utils import timezone

from apps.courses import video
from apps.courses.models import Course, Lesson, LessonProgress, Module, StudyPreferences
from apps.drive.models import GoogleCredential

pytestmark = pytest.mark.django_db

CONTENT = bytes(range(25))  # 25 bytes; ranges are capped at 10 below


@pytest.fixture(autouse=True)
def small_chunks(monkeypatch):
    monkeypatch.setattr(video, "CHUNK_BYTES", 10)


@pytest.fixture
def lesson(db) -> Lesson:
    course = Course.objects.create(title="Curso", drive_folder_id="root")
    module = Module.objects.create(course=course, title="M1", drive_folder_id="m1")
    return Lesson.objects.create(
        module=module,
        title="Aula",
        drive_file_id="vid",
        drive_name_original="Aula.mp4",
        mime_type="video/mp4",
        duration_seconds=600,
    )


@pytest.fixture
def drive(fake_drive, google_connected):
    fake_drive.file("vid", "Aula.mp4", "root", content=CONTENT)
    return fake_drive


def get_video(client, lesson: Lesson, range_header: str | None = None):
    headers = {"HTTP_RANGE": range_header} if range_header else {}
    return client.get(f"/api/lessons/{lesson.pk}/video", **headers)


def body(response) -> bytes:
    return b"".join(response.streaming_content)


# --- ranges ------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("header", "expected"),
    [
        (None, "bytes=0-9"),
        ("", "bytes=0-9"),
        ("bytes=0-", "bytes=0-9"),
        ("bytes=0-1", "bytes=0-1"),  # Safari's probe
        ("bytes=100-", "bytes=100-109"),
        ("bytes=100-104", "bytes=100-104"),
        ("bytes=100-500", "bytes=100-109"),
        ("bytes=-4", "bytes=-4"),
        ("bytes=-500", "bytes=-10"),
        ("bytes=0-1, 5-6", "bytes=0-1"),  # several ranges: the first one
        ("bytes=9-3", "bytes=0-9"),  # unusable: from the start
        ("bytes=-0", "bytes=0-9"),
        ("items=0-5", "bytes=0-9"),
    ],
)
def test_upstream_range_is_the_first_range_capped(header, expected):
    assert video.upstream_range(header) == expected


def test_streams_a_capped_range_with_its_headers(auth_client, lesson, drive):
    response = get_video(auth_client, lesson, "bytes=0-")

    assert response.status_code == 206
    assert body(response) == CONTENT[:10]
    assert response["Content-Range"] == "bytes 0-9/25"
    assert response["Content-Length"] == "10"
    assert response["Content-Type"] == "video/mp4"
    assert response["Accept-Ranges"] == "bytes"
    assert response["Cache-Control"] == "private, max-age=3600"
    assert drive.media_calls[0]["url"] == "https://www.googleapis.com/drive/v3/files/vid"
    assert drive.media_calls[0]["headers"]["Range"] == "bytes=0-9"
    assert drive.media_calls[0]["headers"]["Authorization"] == "Bearer ya29.valid-access"


@pytest.mark.parametrize(
    ("header", "content_range", "data"),
    [
        ("bytes=20-", "bytes 20-24/25", CONTENT[20:]),  # the Drive stops at the end
        ("bytes=5-6", "bytes 5-6/25", CONTENT[5:7]),
        ("bytes=-3", "bytes 22-24/25", CONTENT[22:]),
        (None, "bytes 0-9/25", CONTENT[:10]),
    ],
)
def test_serves_the_range_the_browser_asked(
    auth_client, lesson, drive, header, content_range, data
):
    response = get_video(auth_client, lesson, header)

    assert response.status_code == 206
    assert response["Content-Range"] == content_range
    assert body(response) == data


def test_range_past_the_end_is_416_with_the_size(auth_client, lesson, drive):
    response = get_video(auth_client, lesson, "bytes=30-")

    assert response.status_code == 416
    assert response["Content-Range"] == "bytes */25"


def test_content_type_comes_from_the_drive_when_it_names_a_video(auth_client, lesson, drive):
    drive.items["vid"].media_type = "video/webm"
    assert get_video(auth_client, lesson)["Content-Type"] == "video/webm"

    drive.items["vid"].media_type = "application/octet-stream"
    assert get_video(auth_client, lesson)["Content-Type"] == "video/mp4"  # recorded at import


def test_the_upstream_reply_is_closed_when_the_browser_goes_away(
    auth_client, lesson, drive, monkeypatch
):
    replies = []

    def tracking(url, *, headers, params):
        replies.append(drive.media(url, headers=headers, params=params))
        return replies[-1]

    monkeypatch.setattr("apps.drive.client.media_transport", tracking)
    monkeypatch.setattr(video, "READ_BYTES", 4)

    response = get_video(auth_client, lesson, "bytes=0-")
    next(iter(response.streaming_content))  # one piece sent, then a seek aborts the request
    response.close()

    assert replies[0].raw.closed


# --- authentication -------------------------------------------------------------------


def test_the_refresh_cookie_authenticates_like_a_video_element(auth_client, lesson, drive):
    auth_client.credentials()  # no Bearer header: <video> only sends cookies

    assert get_video(auth_client, lesson, "bytes=0-1").status_code == 206


def test_requires_a_session(api_client, lesson, drive):
    assert get_video(api_client, lesson).status_code == 401
    assert drive.media_calls == []


# --- errors (the player falls back to the Drive embed) ---------------------------------------


def test_download_blocked_by_the_owner(auth_client, lesson, drive):
    drive.items["vid"].can_download = False

    response = get_video(auth_client, lesson)

    assert response.status_code == 403
    assert response.json()["code"] == "drive_download_blocked"


@pytest.mark.parametrize("reason", ["downloadQuotaExceeded", "cannotDownloadAbusiveFile"])
def test_other_download_refusals(auth_client, lesson, drive, reason):
    drive.fail_next_media(403, reason)

    assert get_video(auth_client, lesson).json()["code"] == "drive_download_blocked"


def test_rate_limit_and_drive_errors(auth_client, lesson, drive):
    drive.fail_next_media(429)
    assert get_video(auth_client, lesson).json()["code"] == "drive_rate_limited"

    drive.fail_next_media(503)
    response = get_video(auth_client, lesson)
    assert response.status_code == 502
    assert response.json()["code"] == "drive_error"


def test_file_gone_from_the_drive(auth_client, lesson, drive):
    drive.remove("vid")

    assert get_video(auth_client, lesson).json()["code"] == "drive_not_found"


def test_google_not_connected(auth_client, lesson, fake_drive):
    response = get_video(auth_client, lesson)

    assert response.status_code == 409
    assert response.json()["code"] == "google_not_connected"
    assert fake_drive.media_calls == []


def test_lesson_missing_in_drive_is_404_without_asking_the_drive(auth_client, lesson, drive):
    Lesson.objects.filter(pk=lesson.pk).update(missing_in_drive=True)

    assert get_video(auth_client, lesson).status_code == 404
    assert drive.media_calls == []


def test_a_rejected_token_is_renewed_once(auth_client, lesson, drive, monkeypatch):
    refreshed = []

    def fake_refresh(credential, creds):
        refreshed.append(True)
        creds.token = "ya29.renewed"

    monkeypatch.setattr("apps.drive.client.refresh", fake_refresh)
    drive.fail_next_media(401)

    response = get_video(auth_client, lesson, "bytes=0-1")

    assert response.status_code == 206
    assert refreshed == [True]
    assert drive.media_calls[-1]["headers"]["Authorization"] == "Bearer ya29.renewed"
    # The renewed token is persisted for the next requests.
    assert GoogleCredential.load().access_token == "ya29.renewed"


def test_a_token_rejected_twice_asks_to_reconnect(auth_client, lesson, drive, monkeypatch):
    monkeypatch.setattr("apps.drive.client.refresh", lambda credential, creds: None)
    drive.fail_next_media(401, times=2)

    response = get_video(auth_client, lesson)

    assert response.status_code == 409
    assert response.json()["code"] == "google_reconnect_required"


# --- lesson detail: which player ------------------------------------------------------------


def detail(client, lesson: Lesson) -> dict:
    return client.get(f"/api/lessons/{lesson.pk}").json()


def test_playable_formats_get_the_stream_url(auth_client, lesson, google_connected):
    assert detail(auth_client, lesson)["stream_url"] == f"/api/lessons/{lesson.pk}/video"

    for mime in ("video/webm", "video/quicktime", "video/x-m4v"):
        Lesson.objects.filter(pk=lesson.pk).update(mime_type=mime)
        assert detail(auth_client, lesson)["stream_url"] is not None


@pytest.mark.parametrize(
    "mime", ["video/x-matroska", "video/x-msvideo", "application/octet-stream"]
)
def test_formats_browsers_dont_play_use_the_drive_embed(
    auth_client, lesson, google_connected, mime
):
    Lesson.objects.filter(pk=lesson.pk).update(mime_type=mime)

    assert detail(auth_client, lesson)["stream_url"] is None


def test_no_stream_url_without_a_usable_google_connection(auth_client, lesson):
    assert detail(auth_client, lesson)["stream_url"] is None  # never connected

    GoogleCredential.objects.create(
        email="a@b.c",
        access_token="x",
        refresh_token="y",
        scopes=["https://www.googleapis.com/auth/drive.readonly"],
        expires_at=timezone.now(),
        needs_reconnect=True,
    )
    assert detail(auth_client, lesson)["stream_url"] is None


def test_no_stream_url_for_a_lesson_missing_in_drive(auth_client, lesson, google_connected):
    Lesson.objects.filter(pk=lesson.pk).update(missing_in_drive=True)

    assert detail(auth_client, lesson)["stream_url"] is None


# --- resume position --------------------------------------------------------------------------


def heartbeat(client, lesson: Lesson, **body):
    return client.post(f"/api/lessons/{lesson.pk}/heartbeat", body, format="json")


def test_heartbeat_records_the_video_position(auth_client, lesson):
    response = heartbeat(auth_client, lesson, seconds=15, position=134)

    assert response.status_code == 200
    assert response.json()["position_seconds"] == 134
    assert response.json()["time_on_page_seconds"] == 15

    # Without a position (Drive embed) the last one is kept.
    assert heartbeat(auth_client, lesson, seconds=15).json()["position_seconds"] == 134
    # Back to the start is a position too.
    assert heartbeat(auth_client, lesson, seconds=0, position=0).json()["position_seconds"] == 0
    assert detail(auth_client, lesson)["progress"]["position_seconds"] == 0


def test_heartbeat_rejects_impossible_positions(auth_client, lesson):
    assert heartbeat(auth_client, lesson, seconds=0, position=-1).status_code == 400
    assert heartbeat(auth_client, lesson, seconds=0, position=10**9).status_code == 400
    assert not LessonProgress.objects.filter(lesson=lesson).exists()


# --- preference ------------------------------------------------------------------------------


def test_autoplay_next_is_on_by_default_and_can_be_turned_off(auth_client):
    assert auth_client.get("/api/preferences").json()["autoplay_next"] is True

    response = auth_client.patch("/api/preferences", {"autoplay_next": False}, format="json")

    assert response.json()["autoplay_next"] is False
    assert StudyPreferences.load().autoplay_next is False
