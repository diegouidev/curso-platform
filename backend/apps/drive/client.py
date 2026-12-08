"""Read-only Google Drive client.

This is the ONLY module allowed to talk to the Drive API. It exposes metadata reads
(`files.list`, `files.get`, `about.get`) and a single read of file contents, `open_media`:
one byte range of a lesson video, streamed through to the browser's <video> player and never
stored. A test scans this file and fails on any write method, on any other download path and
on writes to disk, so keep it that way.
"""

import json
import logging
import random
import threading
import time
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from typing import Any

import httplib2
import requests
from google.auth.exceptions import RefreshError
from google.oauth2.credentials import Credentials
from googleapiclient.discovery import build
from googleapiclient.errors import HttpError
from requests.adapters import HTTPAdapter

from .credentials import google_credentials, refresh
from .errors import (
    DriveAccessDenied,
    DriveApiDisabled,
    DriveDownloadBlocked,
    DriveError,
    DriveNotFound,
    DriveRateLimited,
    GoogleError,
    GoogleReconnectRequired,
)
from .models import GoogleCredential

logger = logging.getLogger(__name__)

FOLDER_MIME = "application/vnd.google-apps.folder"
SHORTCUT_MIME = "application/vnd.google-apps.shortcut"

LIST_FIELDS = (
    "nextPageToken, files(id, name, mimeType, videoMediaMetadata(durationMillis), "
    "modifiedTime, shortcutDetails(targetId, targetMimeType))"
)
GET_FIELDS = "id, name, mimeType, shortcutDetails(targetId, targetMimeType)"

RATE_LIMIT_REASONS = {"rateLimitExceeded", "userRateLimitExceeded"}
RETRYABLE_STATUS = {429, 500, 502, 503, 504}

MEDIA_URL = "https://www.googleapis.com/drive/v3/files/{}"
# The owner disabled downloads for viewers, Google flagged the file, or the file's download
# quota ran out: the official /preview embed may still play it, so the player falls back.
DOWNLOAD_BLOCKED_REASONS = {
    "cannotDownloadFile",
    "cannotDownloadAbusiveFile",
    "downloadQuotaExceeded",
}
# 416 (range past the end) goes back to the browser as is, like any range reply.
MEDIA_PASSTHROUGH_STATUS = {200, 206, 416}
# (connect, read between bytes), in seconds.
MEDIA_TIMEOUT = (5, 30)


def _reason(error: HttpError) -> str:
    try:
        payload = json.loads(error.content.decode() if error.content else "{}")
        errors = payload.get("error", {}).get("errors") or []
        return errors[0].get("reason", "") if errors else ""
    except (ValueError, AttributeError):
        return ""


def _status(error: HttpError) -> int:
    return int(getattr(error.resp, "status", 0) or 0)


class DriveClient:
    def __init__(
        self,
        service: Any,
        *,
        on_unauthorized: Callable[[], None] | None = None,
        max_retries: int = 5,
        sleep: Callable[[float], None] | None = None,
    ) -> None:
        self._service = service
        self._on_unauthorized = on_unauthorized
        self._max_retries = max_retries
        self._sleep = sleep

    # --- public, read-only API ---------------------------------------------------
    def about(self) -> dict:
        return self._execute(lambda: self._service.about().get(fields="user(emailAddress)"))

    def get_file(self, file_id: str) -> dict:
        return self._execute(
            lambda: self._service.files().get(
                fileId=file_id, fields=GET_FIELDS, supportsAllDrives=True
            )
        )

    def list_children(self, folder_id: str) -> Iterator[dict]:
        """Yield every non-trashed direct child of a folder, following all pages."""
        page_token: str | None = None
        while True:
            response = self._execute(
                lambda token=page_token: self._service.files().list(
                    q=f"'{folder_id}' in parents and trashed = false",
                    fields=LIST_FIELDS,
                    pageSize=1000,
                    pageToken=token,
                    supportsAllDrives=True,
                    includeItemsFromAllDrives=True,
                )
            )
            yield from response.get("files", [])
            page_token = response.get("nextPageToken")
            if not page_token:
                return

    # --- internals ---------------------------------------------------------------
    def _execute(self, make_request: Callable[[], Any]) -> dict:
        attempt = 0
        refreshed = False
        while True:
            try:
                return make_request().execute()
            except HttpError as error:
                status, reason = _status(error), _reason(error)
                if status == 401 and not refreshed and self._on_unauthorized:
                    refreshed = True
                    self._on_unauthorized()
                    continue
                if status == 401:
                    raise GoogleReconnectRequired() from error
                retryable = status in RETRYABLE_STATUS or (
                    status == 403 and reason in RATE_LIMIT_REASONS
                )
                if not retryable:
                    raise self._translate(status, reason) from error
                if attempt >= self._max_retries:
                    if status == 429 or reason in RATE_LIMIT_REASONS:
                        raise DriveRateLimited() from error
                    raise DriveError() from error
            except RefreshError as error:
                raise GoogleReconnectRequired() from error
            except (OSError, httplib2.HttpLib2Error) as error:  # network blips, timeouts
                if attempt >= self._max_retries:
                    raise DriveError() from error
            delay = min(2**attempt, 32) + random.uniform(0, 1)  # noqa: S311 - jitter only
            logger.info("Drive request retry %s in %.1fs", attempt + 1, delay)
            (self._sleep or time.sleep)(delay)
            attempt += 1

    @staticmethod
    def _translate(status: int, reason: str) -> DriveError:
        if reason in {"accessNotConfigured", "SERVICE_DISABLED"}:
            return DriveApiDisabled()
        if status == 404:
            return DriveNotFound()
        if status == 403:
            return DriveAccessDenied()
        return DriveError()


def build_service(credentials: Any) -> Any:
    # cache_discovery=False: the discovery document ships with the library (no network).
    return build("drive", "v3", credentials=credentials, cache_discovery=False)


@contextmanager
def drive_client() -> Iterator[tuple[GoogleCredential, DriveClient]]:
    """Authenticated read-only client; refreshed tokens are persisted on exit."""
    with google_credentials() as (credential, creds):
        service = build_service(creds)
        client = DriveClient(service, on_unauthorized=lambda: refresh(credential, creds))
        yield credential, client


# --- Lesson video: the only read of file contents ---------------------------------------

_media_session: requests.Session | None = None
_media_session_lock = threading.Lock()


def _session() -> requests.Session:
    """One pooled session per process: a seek doesn't pay a new TLS handshake."""
    global _media_session
    with _media_session_lock:
        if _media_session is None:
            session = requests.Session()
            session.mount("https://", HTTPAdapter(pool_connections=1, pool_maxsize=16))
            _media_session = session
        return _media_session


def media_transport(url: str, *, headers: dict, params: dict) -> requests.Response:
    """GET with the body left unread (streamed). The tests and the E2E stack replace it."""
    return _session().get(url, headers=headers, params=params, stream=True, timeout=MEDIA_TIMEOUT)


def _get_media(file_id: str, creds: Credentials, byte_range: str) -> requests.Response:
    headers = {
        "Authorization": f"Bearer {creds.token}",
        "Range": byte_range,
        # Bytes as stored: a compressed reply would not match its Content-Length once decoded.
        "Accept-Encoding": "identity",
    }
    params = {"alt": "media", "supportsAllDrives": "true"}
    try:
        return media_transport(MEDIA_URL.format(file_id), headers=headers, params=params)
    except requests.RequestException as error:
        raise DriveError() from error


def _media_reason(response: requests.Response) -> str:
    try:
        errors = response.json().get("error", {}).get("errors") or []
        return errors[0].get("reason", "") if errors else ""
    except (ValueError, AttributeError):
        return ""


def _media_error(status: int, reason: str) -> GoogleError:
    if status == 401:
        return GoogleReconnectRequired()
    if reason in DOWNLOAD_BLOCKED_REASONS:
        return DriveDownloadBlocked()
    if status == 429 or reason in RATE_LIMIT_REASONS:
        return DriveRateLimited()
    return DriveClient._translate(status, reason)


def open_media(file_id: str, byte_range: str) -> requests.Response:
    """One byte range of a video, for the player (`byte_range` like "bytes=0-8388607").

    Returns the Drive's reply with the body still unread: 206 (or 200 if the range was
    ignored, 416 if it starts past the end). The caller streams it to the browser, never to
    disk, and must close it. Anything else raises a GoogleError. No retries: the player asks
    again for the range it still needs.
    """
    with google_credentials() as (credential, creds):
        response = _get_media(file_id, creds, byte_range)
        if response.status_code == 401:  # token revoked or expired early: renew once
            response.close()
            refresh(credential, creds)
            response = _get_media(file_id, creds, byte_range)
    if response.status_code in MEDIA_PASSTHROUGH_STATUS:
        return response
    reason = _media_reason(response)
    response.close()
    logger.warning("Drive video %s: HTTP %s %s", file_id, response.status_code, reason)
    raise _media_error(response.status_code, reason)
