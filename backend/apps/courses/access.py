"""Courses whose Drive folder can no longer be read: deleted, in the trash, or no longer
shared with the connected Google account (the "link died").

A course is flagged (`Course.folder_access_lost_at`) when a sync of its own folder fails
that way, the daily automatic one included, or when "Verificar agora" checks every course.
It is cleared as soon as the folder reads again: a successful sync, a check, or
"Trocar pasta do Drive" pointing the course at a new folder.
"""

from dataclasses import dataclass, field

from django.conf import settings
from django.utils import timezone

from apps.drive.client import drive_client
from apps.drive.errors import DriveAccessDenied, DriveNotFound

from .models import Course
from .scanner import NotAFolder, get_root_folder

LOST = (DriveNotFound, DriveAccessDenied, NotAFolder)
LOST_CODES = frozenset(error.code for error in LOST)


def mark_lost(course_id: int) -> None:
    """Keeps the first time it was noticed."""
    Course.objects.filter(pk=course_id, folder_access_lost_at__isnull=True).update(
        folder_access_lost_at=timezone.now()
    )


def lost_courses() -> list[Course]:
    return list(Course.objects.filter(folder_access_lost_at__isnull=False).order_by("title"))


@dataclass
class CheckResult:
    checked: int = 0
    lost: list[Course] = field(default_factory=list)


def check_all() -> CheckResult:
    """One `files.get` per course folder (no scan). Other Drive errors (rate limit,
    Google disconnected) are raised: nothing was learned about the folders."""
    result = CheckResult()
    with drive_client() as (_, client):
        for course in Course.objects.order_by("title"):
            result.checked += 1
            try:
                get_root_folder(client, course.drive_folder_id)
            except LOST:
                mark_lost(course.pk)
                result.lost.append(course)
            else:
                Course.objects.filter(pk=course.pk).update(folder_access_lost_at=None)
    return result


def alert_message(courses: list[Course]) -> tuple[str, str]:
    lines = [
        "A pasta do Google Drive destes cursos não abre mais (foi removida ou deixou de ser "
        "compartilhada com a sua conta):",
        "",
    ]
    for course in courses:
        lines.append(f"- {course.title}: {settings.FRONTEND_URL}/courses/{course.pk}")
    lines += [
        "",
        'Se o curso tem um link novo, use "Trocar pasta do Drive" no menu do curso: o '
        "progresso e as anotações continuam.",
    ]
    return "Cursos sem acesso à pasta do Drive", "\n".join(lines)
