"""Apply a ScanResult to the database, idempotently.

Rules:
- Everything is matched by Drive id (folder id for modules, file id for lessons/attachments).
- A video or module folder the Drive now lists under a new id (re-uploaded, or the whole
  course moved to another folder: "Trocar pasta do Drive") takes over the lesson/module
  with the same name in the same place, when exactly one candidate fits on each side.
- Titles the user edited (`title_is_custom`) are never overwritten.
- Lessons are never deleted: when a file disappears it is flagged `missing_in_drive`, so
  progress and notes survive. It is un-flagged if the file comes back.
- Order follows natural sort of Drive names unless the user reordered that level, in which
  case existing items keep their order and new ones are appended.
- Attachments carry no user data and are simply removed when they disappear.
"""

from collections import defaultdict
from collections.abc import Callable, Hashable, Iterable, Sequence
from dataclasses import dataclass, field

from django.db import transaction
from django.db.models import Max, Q
from django.utils import timezone

from .models import Attachment, Course, Lesson, Module, StudyPreferences
from .naming import fold_name, make_title, natural_key, path_key, stem_key
from .scanner import ScannedFile, ScannedModule, ScanResult

GENERAL_MODULE_TITLE = "Geral"
PATH_SEPARATOR = " / "


@dataclass
class SyncStats:
    modules_created: int = 0
    modules_missing: int = 0
    lessons_created: int = 0
    lessons_updated: int = 0
    lessons_missing: int = 0
    lessons_restored: int = 0
    # Lessons that kept their progress under a new Drive id (see _rematch).
    lessons_relinked: int = 0
    attachments: int = 0
    warnings: list[str] = field(default_factory=list)

    def as_dict(self) -> dict:
        return dict(self.__dict__)


def _is_native_doc(mime_type: str) -> bool:
    return mime_type.startswith("application/vnd.google-apps.")


def _repeats(title: str, folder: str) -> bool:
    """`title` starts with the whole `folder` name ("01 - Welcome - Parte 1" / "01 - Welcome")."""
    t, f = title.casefold(), folder.casefold()
    return t.startswith(f) and (len(t) == len(f) or not t[len(f)].isalnum())


def drive_file_title(
    name: str, mime_type: str, path: list[str], *, clean: bool, remove: Sequence[str] = ()
) -> str:
    """Title derived from the Drive: nested folders prefix it ("Parte 1 / Aula 3")."""
    title = make_title(name, is_file=not _is_native_doc(mime_type), clean=clean, remove=remove)
    if not path:
        return title
    folders = [make_title(part, is_file=False, clean=clean, remove=remove) for part in path]
    if clean and _repeats(title, folders[-1]):
        # "01 - Welcome / 01 - Welcome - Parte 1" reads better as "01 - Welcome - Parte 1".
        folders.pop()
    return PATH_SEPARATOR.join([*folders, title])


def drive_lesson_titles(
    name: str, mime_type: str, path: list[str], *, clean: bool, remove: Sequence[str] = ()
) -> tuple[str, str]:
    """(section, title) of a lesson: the first sub-folder below the module is its section,
    deeper folders still prefix the title ("Parte 1" + "Extras / Aula 3")."""
    section = make_title(path[0], is_file=False, clean=clean, remove=remove) if path else ""
    return section, drive_file_title(name, mime_type, path[1:], clean=clean, remove=remove)


def drive_module_title(name: str, *, is_root: bool, clean: bool, remove: Sequence[str] = ()) -> str:
    if is_root:
        return GENERAL_MODULE_TITLE
    return make_title(name, is_file=False, clean=clean, remove=remove)


def _file_title(file: ScannedFile, clean: bool, remove: Sequence[str]) -> str:
    return drive_file_title(file.name, file.mime_type, file.path, clean=clean, remove=remove)


def _module_title(module: ScannedModule, clean: bool, remove: Sequence[str]) -> str:
    return drive_module_title(module.name, is_root=module.is_root, clean=clean, remove=remove)


def _sort_files(files: list[ScannedFile]) -> list[ScannedFile]:
    return sorted(files, key=lambda f: path_key([*f.path, f.name]))


def _one_to_one[A, B](
    olds: Iterable[A],
    news: Iterable[B],
    old_key: Callable[[A], Hashable],
    new_key: Callable[[B], Hashable],
) -> list[tuple[A, B]]:
    """Pairs whose key is shared by exactly one old and one new item: with two candidates
    on either side, nothing is guessed."""
    by_old: dict[Hashable, list[A]] = defaultdict(list)
    by_new: dict[Hashable, list[B]] = defaultdict(list)
    for item in olds:
        by_old[old_key(item)].append(item)
    for item in news:
        by_new[new_key(item)].append(item)
    return [
        (group[0], by_new[key][0])
        for key, group in by_old.items()
        if len(group) == 1 and len(by_new.get(key, ())) == 1
    ]


class _Syncer:
    def __init__(self, course: Course, scan: ScanResult) -> None:
        self.course = course
        self.scan = scan
        self.clean = course.clean_titles
        self.remove = StudyPreferences.load().removal_terms
        self.stats = SyncStats()
        self.modules = {m.drive_folder_id: m for m in course.modules.all()}
        self.lessons = {
            lesson.drive_file_id: lesson
            for lesson in Lesson.objects.filter(module__course=course).select_related("module")
        }
        self.attachments = {
            a.drive_file_id: a
            for a in Attachment.objects.filter(
                Q(module__course=course) | Q(lesson__module__course=course)
            )
        }
        self.seen_modules: set[str] = set()
        self.seen_lessons: set[str] = set()
        self.seen_attachments: set[str] = set()
        self.relinked: set[int] = set()  # lesson pks

    def run(self) -> SyncStats:
        self._sync_course()
        self._rematch_modules()
        self._rematch_lessons()
        scanned = sorted(self.scan.modules, key=lambda m: (not m.is_root, natural_key(m.name)))
        next_order = self._next_module_order()
        for index, scanned_module in enumerate(scanned):
            if not scanned_module.files:
                continue
            module, next_order = self._sync_module(scanned_module, index, next_order)
            lessons_by_stem = self._sync_lessons(module, scanned_module)
            self._sync_attachments(module, scanned_module, lessons_by_stem)
        self._flag_missing()
        return self.stats

    # --- course / modules -------------------------------------------------------------
    def _sync_course(self) -> None:
        course = self.course
        # The scanned folder: the course's own, or the new one of a "relink" job.
        course.drive_folder_id = self.scan.root_id
        course.drive_name_original = self.scan.root_name
        if not course.title_is_custom:
            course.title = make_title(
                self.scan.root_name, is_file=False, clean=self.clean, remove=self.remove
            )
        course.last_imported_at = timezone.now()
        course.folder_access_lost_at = None  # the folder was just read
        course.save(
            update_fields=[
                "drive_folder_id",
                "drive_name_original",
                "title",
                "last_imported_at",
                "folder_access_lost_at",
            ]
        )

    # --- new ids for known items -----------------------------------------------------
    def _rematch_modules(self) -> None:
        """A module folder gone from the Drive takes the id of a new folder with the same
        name. The "Geral" module (named "") follows the course to its new root folder."""
        present = {m.folder_id for m in self.scan.modules}
        gone = [
            m for folder_id, m in self.modules.items() if folder_id and folder_id not in present
        ]
        new = [m for m in self.scan.modules if m.files and m.folder_id not in self.modules]
        pairs = _one_to_one(
            gone,
            new,
            lambda module: fold_name(module.drive_name_original),
            lambda scanned: fold_name(scanned.name),
        )
        for module, scanned in pairs:
            del self.modules[module.drive_folder_id]
            module.drive_folder_id = scanned.folder_id
            module.save(update_fields=["drive_folder_id"])
            self.modules[scanned.folder_id] = module

    def _rematch_lessons(self) -> None:
        """A lesson whose video is gone takes the id of a new video with the same name and
        folder path in the same module, so progress, notes and cards stay with it. Lessons
        of a module that is gone as a whole may also pair with videos of a brand-new module
        (the folder was renamed too), never with ones of a module that is still there."""
        new: dict[str, tuple[ScannedModule, ScannedFile]] = {}
        for scanned in self.scan.modules:
            for file in scanned.videos:
                if file.id not in self.lessons:
                    new.setdefault(file.id, (scanned, file))
        present = {file.id for scanned in self.scan.modules for file in scanned.videos}
        gone = [lesson for file_id, lesson in self.lessons.items() if file_id not in present]
        if not new or not gone:
            return

        folder_of = {module.pk: module.drive_folder_id for module in self.modules.values()}
        known_folders = set(self.modules)
        scanned_folders = {scanned.folder_id for scanned in self.scan.modules}

        def lesson_key(lesson: Lesson) -> tuple:
            return (fold_name(lesson.drive_path), stem_key(lesson.drive_name_original))

        def file_key(item: tuple[ScannedModule, ScannedFile]) -> tuple:
            return (fold_name(PATH_SEPARATOR.join(item[1].path)), stem_key(item[1].name))

        same_module = _one_to_one(
            gone,
            new.values(),
            lambda lesson: (folder_of.get(lesson.module_id), *lesson_key(lesson)),
            lambda item: (item[0].folder_id, *file_key(item)),
        )
        self._take_over(same_module, new)

        orphans = [
            lesson
            for lesson in gone
            if lesson.pk not in self.relinked
            and folder_of.get(lesson.module_id) not in scanned_folders
        ]
        newcomers = [item for item in new.values() if item[0].folder_id not in known_folders]
        self._take_over(_one_to_one(orphans, newcomers, lesson_key, file_key), new)

    def _take_over(
        self,
        pairs: list[tuple[Lesson, tuple[ScannedModule, ScannedFile]]],
        new: dict[str, tuple[ScannedModule, ScannedFile]],
    ) -> None:
        for lesson, (_, file) in pairs:
            del self.lessons[lesson.drive_file_id]
            del new[file.id]
            lesson.drive_file_id = file.id
            lesson.save(update_fields=["drive_file_id"])
            self.lessons[file.id] = lesson
            self.relinked.add(lesson.pk)
            self.stats.lessons_relinked += 1

    def _next_module_order(self) -> int:
        current = self.course.modules.aggregate(m=Max("order"))["m"]
        return 0 if current is None else current + 1

    def _sync_module(
        self, scanned: ScannedModule, index: int, next_order: int
    ) -> tuple[Module, int]:
        self.seen_modules.add(scanned.folder_id)
        title = _module_title(scanned, self.clean, self.remove)
        module = self.modules.get(scanned.folder_id)

        if module is None:
            if self.course.modules_order_is_custom:
                order, next_order = next_order, next_order + 1
            else:
                order = index
            module = Module.objects.create(
                course=self.course,
                title=title,
                drive_folder_id=scanned.folder_id,
                drive_name_original=scanned.name,
                order=order,
            )
            self.modules[scanned.folder_id] = module
            self.stats.modules_created += 1
            return module, next_order

        module.drive_name_original = scanned.name
        module.missing_in_drive = False
        if not module.title_is_custom:
            module.title = title
        if not self.course.modules_order_is_custom:
            module.order = index
        module.save(update_fields=["drive_name_original", "missing_in_drive", "title", "order"])
        return module, next_order

    # --- lessons ------------------------------------------------------------------------
    def _sync_lessons(self, module: Module, scanned: ScannedModule) -> dict[tuple, Lesson]:
        """Returns lessons keyed by (path, stem) so attachments can pair with them."""
        by_stem: dict[tuple, Lesson] = {}
        next_order = (module.lessons.aggregate(m=Max("order"))["m"] or 0) + 1
        for index, file in enumerate(_sort_files(scanned.videos)):
            if file.id in self.seen_lessons:  # same video reachable twice (e.g. via shortcut)
                continue
            self.seen_lessons.add(file.id)
            lesson = self.lessons.get(file.id)
            if module.lessons_order_is_custom and (lesson is None or lesson.module_id != module.pk):
                order, next_order = next_order, next_order + 1
            elif module.lessons_order_is_custom:
                order = lesson.order
            else:
                order = index
            lesson = self._upsert_lesson(lesson, module, file, order)
            by_stem[(tuple(file.path), stem_key(file.name))] = lesson
        return by_stem

    def _upsert_lesson(
        self, lesson: Lesson | None, module: Module, file: ScannedFile, order: int
    ) -> Lesson:
        section, title = drive_lesson_titles(
            file.name, file.mime_type, file.path, clean=self.clean, remove=self.remove
        )
        fields = {
            "module": module,
            "drive_name_original": file.name,
            "drive_path": PATH_SEPARATOR.join(file.path),
            "section": section,
            "mime_type": file.mime_type,
            "drive_modified_at": file.modified_at,
            "order": order,
            "missing_in_drive": False,
        }
        if file.duration_seconds is not None:
            fields["duration_seconds"] = file.duration_seconds

        if lesson is None:
            lesson = Lesson.objects.create(drive_file_id=file.id, title=title, **fields)
            self.lessons[file.id] = lesson
            self.stats.lessons_created += 1
            return lesson

        relinked = lesson.pk in self.relinked
        if lesson.missing_in_drive and not relinked:
            self.stats.lessons_restored += 1
        if not lesson.title_is_custom:
            fields["title"] = title
        changed = [name for name, value in fields.items() if getattr(lesson, name) != value]
        if changed:
            for name in changed:
                setattr(lesson, name, fields[name])
            lesson.save(update_fields=changed)
            if set(changed) - {"order", "missing_in_drive"} and not relinked:
                self.stats.lessons_updated += 1
        return lesson

    # --- attachments -------------------------------------------------------------------
    def _sync_attachments(
        self, module: Module, scanned: ScannedModule, lessons_by_stem: dict[tuple, Lesson]
    ) -> None:
        for index, file in enumerate(_sort_files(scanned.others)):
            if file.id in self.seen_attachments:
                continue
            self.seen_attachments.add(file.id)
            lesson = lessons_by_stem.get((tuple(file.path), stem_key(file.name)))
            owner = (
                {"lesson": lesson, "module": None} if lesson else {"lesson": None, "module": module}
            )
            values = {
                "title": _file_title(file, self.clean, self.remove),
                "mime_type": file.mime_type,
                "order": index,
                **owner,
            }
            attachment = self.attachments.get(file.id)
            if attachment is None:
                Attachment.objects.create(drive_file_id=file.id, **values)
            else:
                for name, value in values.items():
                    setattr(attachment, name, value)
                attachment.save()
            self.stats.attachments += 1

    # --- disappearances --------------------------------------------------------------
    def _move_missing_lessons_last(self) -> None:
        """In naturally-ordered modules, lessons gone from the Drive go after the live ones
        (otherwise their stale order would collide with new lessons)."""
        for module in self.modules.values():
            if module.lessons_order_is_custom:
                continue
            in_module = [x for x in self.lessons.values() if x.module_id == module.pk]
            gone = sorted(
                (x for x in in_module if x.drive_file_id not in self.seen_lessons),
                key=lambda x: (x.order, x.pk),
            )
            if not gone:
                continue
            live = [x.order for x in in_module if x.drive_file_id in self.seen_lessons]
            base = max(live, default=-1) + 1
            for offset, lesson in enumerate(gone):
                if lesson.order != base + offset:
                    lesson.order = base + offset
                    lesson.save(update_fields=["order"])

    def _flag_missing(self) -> None:
        for folder_id, module in self.modules.items():
            if folder_id and folder_id not in self.seen_modules and not module.missing_in_drive:
                module.missing_in_drive = True
                module.save(update_fields=["missing_in_drive"])
                self.stats.modules_missing += 1
        for file_id, lesson in self.lessons.items():
            if file_id not in self.seen_lessons and not lesson.missing_in_drive:
                lesson.missing_in_drive = True
                lesson.save(update_fields=["missing_in_drive"])
                self.stats.lessons_missing += 1
        self._move_missing_lessons_last()
        gone = set(self.attachments) - self.seen_attachments
        if gone:
            Attachment.objects.filter(pk__in=[self.attachments[i].pk for i in gone]).delete()


def apply_scan(course: Course, scan: ScanResult) -> SyncStats:
    with transaction.atomic():
        return _Syncer(course, scan).run()
