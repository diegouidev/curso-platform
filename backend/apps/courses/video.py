"""The lesson video for the app's own <video> player.

The browser asks for byte ranges (`Range: bytes=…`); each one is fetched from the Drive and
streamed straight through, never stored. Ranges are capped at CHUNK_BYTES: an open range
("bytes=0-", what Chrome asks first) would otherwise keep a gunicorn thread busy for the
whole file while the browser only buffers a few seconds. A shorter reply is standard (the
Content-Range says what was sent), so the player simply asks for the next range.
"""

import re
from collections.abc import Iterator

import requests
from django.http import HttpResponse, StreamingHttpResponse
from django.http.response import HttpResponseBase

from apps.drive.models import GoogleCredential

from .models import Lesson

# What browsers play natively (QuickTime when it holds H.264, as most .mov do). Anything
# else (.mkv, .avi, .wmv…) only plays in the Drive embed, which transcodes.
STREAMABLE_MIME_TYPES = frozenset({"video/mp4", "video/x-m4v", "video/webm", "video/quicktime"})
CHUNK_BYTES = 8 * 1024 * 1024
READ_BYTES = 64 * 1024
RANGE = re.compile(r"^bytes=(\d*)-(\d*)$")
# The browser may keep ranges for a while (seeking back); never in a shared cache.
CACHE_CONTROL = "private, max-age=3600"


def stream_url(lesson: Lesson) -> str | None:
    """Where the player gets the video, or None to use the Drive embed right away."""
    if lesson.missing_in_drive or lesson.mime_type not in STREAMABLE_MIME_TYPES:
        return None
    credential = GoogleCredential.load()
    if credential is None or credential.needs_reconnect:
        return None
    return f"/api/lessons/{lesson.pk}/video"


def upstream_range(header: str | None) -> str:
    """The range to ask the Drive for: the browser's (first) range, capped at CHUNK_BYTES.

    No or an unusable Range header means "from the start", like `bytes=0-`.
    """
    match = RANGE.match((header or "").split(",")[0].strip())
    if match:
        first, last = match.groups()
        if first:
            start = int(first)
            end = start + CHUNK_BYTES - 1
            if last and int(last) >= start:
                return f"bytes={start}-{min(end, int(last))}"
            if not last:
                return f"bytes={start}-{end}"
        elif last and int(last) > 0:  # suffix: the last N bytes
            return f"bytes=-{min(int(last), CHUNK_BYTES)}"
    return f"bytes=0-{CHUNK_BYTES - 1}"


def video_response(upstream: requests.Response, lesson: Lesson) -> HttpResponseBase:
    """The Drive's reply as the browser's reply: status, size and range headers, body."""
    if upstream.status_code == 416:
        upstream.close()
        response = HttpResponse(status=416)
        if "Content-Range" in upstream.headers:  # "bytes */<size>"
            response["Content-Range"] = upstream.headers["Content-Range"]
        return response

    response = StreamingHttpResponse(
        _body(upstream), status=upstream.status_code, content_type=_content_type(upstream, lesson)
    )
    for name in ("Content-Length", "Content-Range"):
        if name in upstream.headers:
            response[name] = upstream.headers[name]
    response["Accept-Ranges"] = "bytes"
    response["Cache-Control"] = CACHE_CONTROL
    return response


def _body(upstream: requests.Response) -> Iterator[bytes]:
    # Django closes the generator when the browser goes away (a seek aborts the request):
    # `finally` then releases the connection to the Drive.
    try:
        yield from upstream.iter_content(READ_BYTES)
    finally:
        upstream.close()


def _content_type(upstream: requests.Response, lesson: Lesson) -> str:
    """The Drive's type when it names a video; else the one recorded at import."""
    for candidate in (upstream.headers.get("Content-Type", ""), lesson.mime_type):
        if candidate.startswith("video/"):
            return candidate
    return "application/octet-stream"
