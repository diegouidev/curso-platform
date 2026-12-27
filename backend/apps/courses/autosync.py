"""Automatic daily sync with the Drive, run by the scheduler (`manage.py scheduled_tasks`).

Each active (not archived) course is synced when it had no import/sync job in the last
SYNC_EVERY hours, manual ones included, and failures wait for the next day as well, so a
broken folder isn't retried every few minutes. Jobs run one at a time, inline in the
scheduler process; while one runs, later scheduler ticks skip the whole sync.
New lessons then show up as "new" until opened (see Course.new_lessons_seen_at).
Bundles are listed first, once a day too: a new sub-folder becomes a course, which the same
loop then imports.
Courses that lose access to their folder in a run are flagged (courses/access.py), and an
alert goes out on the reminder channels, if any, once per course.
"""

import logging
from datetime import datetime, timedelta

from django.db.models import Exists, OuterRef
from django.utils import timezone

from apps.core.exceptions import AppError
from apps.drive.client import drive_client
from apps.drive.models import GoogleCredential

from . import access, bundles, jobs, reminders
from .models import Bundle, Course, ImportJob, StudyPreferences

logger = logging.getLogger(__name__)

SYNC_EVERY = timedelta(hours=23)
# Errors that will fail every course the same way: stop instead of trying the rest.
STOP_CODES = {"google_not_configured", "google_not_connected", "google_reconnect_required"}


def _any_job_running() -> bool:
    active = list(
        ImportJob.objects.filter(status__in=[ImportJob.Status.PENDING, ImportJob.Status.RUNNING])
    )
    for job in active:
        job.fail_if_stale()
    return any(job.is_active for job in active)


def discover_bundle_courses(now: datetime) -> int:
    """Lists the sub-folders of every active bundle not listed in the last day; returns how
    many courses that created. A bundle whose folder fails is skipped (logged)."""
    due = Bundle.objects.filter(is_archived=False).exclude(last_synced_at__gte=now - SYNC_EVERY)
    created = 0
    for bundle in due:
        if bundles.is_running(bundle):
            continue
        try:
            with drive_client() as (_, client):
                created += len(bundles.discover(bundle, client).created)
        except AppError as exc:
            logger.info("Auto sync: bundle %s not listed: %s", bundle.pk, exc.code)
            if exc.code in STOP_CODES:
                break
    return created


def courses_due(now: datetime) -> list[Course]:
    recent = ImportJob.objects.filter(course=OuterRef("pk"), created_at__gte=now - SYNC_EVERY)
    return list(
        Course.objects.filter(is_archived=False)
        .exclude(Exists(recent))
        .order_by("last_imported_at", "pk")
    )


def run_auto_sync(now: datetime | None = None) -> str:
    now = now or timezone.now()
    if not StudyPreferences.load().auto_sync:
        return "sincronização automática desligada"
    credential = GoogleCredential.load()
    if credential is None or credential.needs_reconnect:
        return "Google não conectado"
    if _any_job_running():
        return "já existe uma importação em andamento"

    already_lost = set(
        Course.objects.filter(folder_access_lost_at__isnull=False).values_list("pk", flat=True)
    )
    new_courses = discover_bundle_courses(now)
    synced, failed = [], []
    for course in courses_due(now):
        try:
            job = jobs.create_job(course, ImportJob.Kind.SYNC)
        except jobs.JobAlreadyRunning:
            continue
        jobs.run_job(job.pk)
        job.refresh_from_db()
        if job.status == ImportJob.Status.SUCCESS:
            synced.append(course.title)
            continue
        failed.append(course.title)
        logger.info("Auto sync of course %s failed: %s", course.pk, job.error_code)
        if job.error_code in STOP_CODES:
            break
    if not synced and not failed:
        return "nenhum curso para sincronizar"
    parts = []
    if new_courses:
        parts.append(f"{new_courses} curso(s) novo(s) em pacotes")
    if synced:
        parts.append(f"{len(synced)} sincronizado(s)")
    if failed:
        parts.append(f"{len(failed)} com erro")
    newly_lost = [c for c in access.lost_courses() if c.pk not in already_lost]
    if newly_lost:
        parts.append(f"{len(newly_lost)} sem acesso à pasta{_alert(newly_lost)}")
    return "sincronização automática: " + ", ".join(parts)


def _alert(courses: list[Course]) -> str:
    if not reminders.configured_channels():
        return ""
    result = reminders.send(*access.alert_message(courses))
    return f" (aviso enviado: {', '.join(result.sent)})" if result.sent else " (aviso falhou)"
