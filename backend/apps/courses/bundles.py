"""Bundles ("pacotes"): a Drive folder whose sub-folders are courses of the same school.

- Importing a bundle lists the folder's direct sub-folders (one Drive listing, no deep
  scan) and creates a course for each, in natural order of their names. A course already
  imported on its own from one of those folders is attached instead (its progress stays).
- The courses are then imported one after another by a background "run", each with its own
  ImportJob, exactly like a single course. Jobs are created only when their turn comes: a
  job waiting in line would look stale after 10 minutes. A course with no job yet and never
  imported is "queued" (shown as "Na fila").
- Syncing a bundle lists the sub-folders again (new ones become courses) and syncs every
  course. The daily automatic sync does the listing too, then syncs the courses as usual.
- Videos placed loose in the bundle folder (not in a course folder) are left out.
- Archiving a bundle archives its courses.
"""

import logging
import threading
from dataclasses import dataclass, field
from datetime import timedelta

from django.conf import settings
from django.db import close_old_connections, connections, transaction
from django.utils import timezone
from rest_framework import status

from apps.core.exceptions import AppError
from apps.drive.client import DriveClient

from . import jobs
from .models import Bundle, Course, ImportJob, StudyPreferences
from .naming import is_video, make_title, natural_key
from .scanner import _Entry, _resolve, get_root_folder

logger = logging.getLogger(__name__)

# Between two courses of a run there's no active job: the heartbeat covers that gap.
RUN_ALIVE = timedelta(minutes=2)
# Errors that fail every course the same way: the run stops instead of trying the rest.
STOP_CODES = {"google_not_configured", "google_not_connected", "google_reconnect_required"}


class BundleWithoutCourses(AppError):
    status_code = status.HTTP_400_BAD_REQUEST
    code = "bundle_without_courses"
    message = (
        "Esta pasta não tem subpastas, então não há cursos para criar. "
        "Para importar um curso só, escolha “Um curso”."
    )


class BundleRunning(AppError):
    status_code = status.HTTP_409_CONFLICT
    code = "bundle_running"
    message = "Este pacote já está sendo importado ou sincronizado."


@dataclass
class Listing:
    root: _Entry
    folders: list[_Entry]
    loose_videos: int = 0


def list_course_folders(client: DriveClient, folder_id: str) -> Listing:
    """The bundle folder and its direct sub-folders (shortcuts followed), in natural order."""
    root = get_root_folder(client, folder_id)
    folders: dict[str, _Entry] = {}
    loose = 0
    for item in client.list_children(root.id):
        entry = _resolve(item)
        if entry.is_folder:
            folders.setdefault(entry.id, entry)  # the same folder twice (a shortcut to it)
        elif is_video(entry.mime_type, entry.name):
            loose += 1
    ordered = sorted(folders.values(), key=lambda entry: natural_key(entry.name))
    return Listing(root=root, folders=ordered, loose_videos=loose)


@dataclass
class Discovery:
    created: list[Course] = field(default_factory=list)
    attached: list[Course] = field(default_factory=list)
    loose_videos: int = 0


def apply_listing(bundle: Bundle, listing: Listing) -> Discovery:
    """Creates the courses of new sub-folders, attaches existing ones, keeps the order."""
    result = Discovery(loose_videos=listing.loose_videos)
    remove = StudyPreferences.load().removal_terms
    ids = [folder.id for folder in listing.folders]
    existing = {
        course.drive_folder_id: course for course in Course.objects.filter(drive_folder_id__in=ids)
    }
    with transaction.atomic():
        bundle.drive_name_original = listing.root.name
        if not bundle.title_is_custom:
            bundle.title = make_title(
                listing.root.name, is_file=False, clean=bundle.clean_titles, remove=remove
            )
        bundle.last_synced_at = timezone.now()
        bundle.save(update_fields=["drive_name_original", "title", "last_synced_at"])

        for order, folder in enumerate(listing.folders):
            course = existing.get(folder.id)
            if course is None:
                course = Course.objects.create(
                    drive_folder_id=folder.id,
                    drive_name_original=folder.name,
                    title=make_title(
                        folder.name, is_file=False, clean=bundle.clean_titles, remove=remove
                    ),
                    clean_titles=bundle.clean_titles,
                    is_archived=bundle.is_archived,
                    bundle=bundle,
                    bundle_order=order,
                )
                result.created.append(course)
                continue
            if course.bundle_id != bundle.pk:
                result.attached.append(course)
            if (course.bundle_id, course.bundle_order) != (bundle.pk, order):
                course.bundle, course.bundle_order = bundle, order
                course.save(update_fields=["bundle", "bundle_order"])
    return result


def discover(bundle: Bundle, client: DriveClient) -> Discovery:
    return apply_listing(bundle, list_course_folders(client, bundle.drive_folder_id))


# --- Runs: import/sync the courses one after another -------------------------------------------


def is_running(bundle: Bundle) -> bool:
    if bundle.run_heartbeat_at is None:
        return False
    if timezone.now() - bundle.run_heartbeat_at < RUN_ALIVE:
        return True
    active = ImportJob.objects.filter(
        course__bundle=bundle, status__in=[ImportJob.Status.PENDING, ImportJob.Status.RUNNING]
    )
    for job in active:
        job.fail_if_stale()
        if job.is_active:
            return True
    return False


def start_run(bundle: Bundle, *, sync_existing: bool) -> None:
    """Imports the courses never imported (and, with sync_existing, syncs the others), one
    at a time, in a background thread (inline when COURSE_IMPORT_ASYNC is off)."""
    with transaction.atomic():
        bundle.refresh_from_db()
        if is_running(bundle):
            raise BundleRunning()
        Bundle.objects.filter(pk=bundle.pk).update(run_heartbeat_at=timezone.now())
    if settings.COURSE_IMPORT_ASYNC:
        thread = threading.Thread(
            target=_thread_main,
            args=(bundle.pk, sync_existing),
            name=f"bundle-run-{bundle.pk}",
            daemon=True,
        )
        thread.start()
    else:
        run(bundle.pk, sync_existing=sync_existing)


def _thread_main(bundle_id: int, sync_existing: bool) -> None:
    close_old_connections()
    try:
        run(bundle_id, sync_existing=sync_existing)
    finally:
        connections.close_all()


def run(bundle_id: int, *, sync_existing: bool) -> None:
    try:
        courses = Course.objects.filter(bundle_id=bundle_id, is_archived=False).order_by(
            "bundle_order", "pk"
        )
        if not sync_existing:
            courses = courses.filter(last_imported_at__isnull=True)
        for course in list(courses):
            Bundle.objects.filter(pk=bundle_id).update(run_heartbeat_at=timezone.now())
            kind = ImportJob.Kind.IMPORT if course.last_imported_at is None else ImportJob.Kind.SYNC
            try:
                job = jobs.create_job(course, kind)
            except jobs.JobAlreadyRunning:
                continue  # synced by someone else right now
            jobs.run_job(job.pk)
            job.refresh_from_db()
            if job.error_code in STOP_CODES:
                logger.info("Bundle %s run stopped: %s", bundle_id, job.error_code)
                break
    except Exception:
        logger.exception("Bundle %s run crashed", bundle_id)
    finally:
        Bundle.objects.filter(pk=bundle_id).update(run_heartbeat_at=None)


def set_archived(bundle: Bundle, archived: bool) -> None:
    with transaction.atomic():
        bundle.is_archived = archived
        bundle.save(update_fields=["is_archived"])
        bundle.courses.update(is_archived=archived)
