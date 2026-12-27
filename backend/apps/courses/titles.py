"""Unwanted terms in titles (StudyPreferences.title_removals), such as a channel name that
whoever re-uploaded a course appended to every file ("… - Catálogo Telegram @canal").

New titles never get them: every title derived from the Drive goes through
naming.make_title(..., remove=terms), on import, sync and title restore. `apply_removals`
cleans what is already saved, right after the list changes. Titles edited by hand
(`title_is_custom`) are left alone; lesson sections, which come from folder names, are
always cleaned. Taking a term off the list doesn't bring it back: the next sync rebuilds the
titles from the Drive names.
"""

from collections.abc import Sequence

from django.db import transaction

from .models import Attachment, Bundle, Course, Lesson, Module
from .naming import remove_terms


def apply_removals(terms: Sequence[str]) -> int:
    """Removes the terms from the saved titles; returns how many items changed."""
    if not terms:
        return 0
    changed = 0
    with transaction.atomic():
        for model in (Bundle, Course, Module):
            updates = []
            for item in model.objects.filter(title_is_custom=False).only("pk", "title"):
                title = remove_terms(item.title, terms)
                if title != item.title:
                    item.title = title
                    updates.append(item)
            model.objects.bulk_update(updates, ["title"], batch_size=500)
            changed += len(updates)

        lessons = []
        for lesson in Lesson.objects.only("pk", "title", "title_is_custom", "section"):
            title = lesson.title if lesson.title_is_custom else remove_terms(lesson.title, terms)
            section = remove_terms(lesson.section, terms)
            if (title, section) != (lesson.title, lesson.section):
                lesson.title, lesson.section = title, section
                lessons.append(lesson)
        Lesson.objects.bulk_update(lessons, ["title", "section"], batch_size=500)
        changed += len(lessons)

        attachments = []
        for attachment in Attachment.objects.only("pk", "title"):
            title = remove_terms(attachment.title, terms)
            if title != attachment.title:
                attachment.title = title
                attachments.append(attachment)
        Attachment.objects.bulk_update(attachments, ["title"], batch_size=500)
        changed += len(attachments)
    return changed
