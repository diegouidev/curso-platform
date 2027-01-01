from django.core.files.uploadedfile import UploadedFile
from drf_spectacular.utils import extend_schema_field
from rest_framework import serializers

from . import cards, planning, video
from . import progress as study
from .models import (
    Attachment,
    Bundle,
    Course,
    ImportJob,
    Lesson,
    LessonProgress,
    Module,
    ReviewCard,
    StudyPreferences,
    Tag,
)
from .naming import extract_folder_id, make_title
from .reminders import configured_channels
from .search import fold

DRIVE_FOLDER_URL = "https://drive.google.com/drive/folders/{}"
DRIVE_FILE_VIEW_URL = "https://drive.google.com/file/d/{}/view"
# Official Drive embed. Plays because the browser is signed in to the account with access.
DRIVE_FILE_PREVIEW_URL = "https://drive.google.com/file/d/{}/preview"
# Native Google files preview on docs.google.com; everything else on the Drive viewer.
NATIVE_PREVIEW_URLS = {
    "application/vnd.google-apps.document": "https://docs.google.com/document/d/{}/preview",
    "application/vnd.google-apps.presentation": "https://docs.google.com/presentation/d/{}/preview",
    "application/vnd.google-apps.spreadsheet": "https://docs.google.com/spreadsheets/d/{}/preview",
}


class ProgressSerializer(serializers.Serializer):
    lessons_total = serializers.IntegerField()
    lessons_completed = serializers.IntegerField()
    percent = serializers.IntegerField(help_text="0-100, rounded down.")
    duration_total_seconds = serializers.IntegerField()
    duration_remaining_seconds = serializers.IntegerField()
    has_durations = serializers.BooleanField(
        help_text="True when at least one counted lesson has a known duration."
    )


def progress_data(
    *, total: int, completed: int, duration_total: int, duration_completed: int, with_duration: int
) -> dict:
    return {
        "lessons_total": total,
        "lessons_completed": completed,
        "percent": (completed * 100 // total) if total else 0,
        "duration_total_seconds": duration_total,
        "duration_remaining_seconds": max(duration_total - duration_completed, 0),
        "has_durations": with_duration > 0,
    }


class ImportStatsSerializer(serializers.Serializer):
    modules_created = serializers.IntegerField()
    modules_missing = serializers.IntegerField()
    lessons_created = serializers.IntegerField()
    lessons_updated = serializers.IntegerField()
    lessons_missing = serializers.IntegerField()
    lessons_restored = serializers.IntegerField()
    lessons_relinked = serializers.IntegerField(
        required=False,
        help_text="Lessons that kept their progress under a new Drive id (same name and "
        "place): re-uploaded videos, or every video after a folder change.",
    )
    attachments = serializers.IntegerField()
    warnings = serializers.ListField(child=serializers.CharField())


class ImportJobSerializer(serializers.ModelSerializer):
    stats = serializers.SerializerMethodField(help_text="Only set once the job succeeded.")

    class Meta:
        model = ImportJob
        fields = [
            "id",
            "course",
            "kind",
            "status",
            "folders_scanned",
            "files_found",
            "stats",
            "error_code",
            "error_message",
            "created_at",
            "updated_at",
            "finished_at",
        ]
        read_only_fields = fields

    @extend_schema_field(ImportStatsSerializer(allow_null=True))
    def get_stats(self, obj: ImportJob) -> dict | None:
        return obj.stats or None


class AttachmentSerializer(serializers.ModelSerializer):
    view_url = serializers.SerializerMethodField()
    preview_url = serializers.SerializerMethodField(help_text="Embeddable preview (iframe).")

    class Meta:
        model = Attachment
        fields = ["id", "title", "drive_file_id", "mime_type", "view_url", "preview_url"]
        read_only_fields = fields

    def get_view_url(self, obj: Attachment) -> str:
        return DRIVE_FILE_VIEW_URL.format(obj.drive_file_id)

    def get_preview_url(self, obj: Attachment) -> str:
        template = NATIVE_PREVIEW_URLS.get(obj.mime_type, DRIVE_FILE_PREVIEW_URL)
        return template.format(obj.drive_file_id)


class LessonSummarySerializer(serializers.ModelSerializer):
    completed = serializers.BooleanField(read_only=True)
    has_note = serializers.BooleanField(read_only=True)
    watched_seconds = serializers.IntegerField(
        read_only=True, help_text="Time with the lesson page visible."
    )
    starred = serializers.BooleanField(read_only=True)
    review_later = serializers.BooleanField(read_only=True)
    difficult = serializers.BooleanField(read_only=True)
    is_new = serializers.BooleanField(
        read_only=True, help_text="Added by a sync after the last 'seen' and never opened."
    )
    attachments = AttachmentSerializer(many=True, read_only=True)

    class Meta:
        model = Lesson
        fields = [
            "id",
            "title",
            "title_is_custom",
            "drive_file_id",
            "drive_name_original",
            "section",
            "duration_seconds",
            "order",
            "is_hidden",
            "missing_in_drive",
            "completed",
            "has_note",
            "watched_seconds",
            "starred",
            "review_later",
            "difficult",
            "is_new",
            "attachments",
        ]
        read_only_fields = fields


class ModuleSerializer(serializers.ModelSerializer):
    lessons = LessonSummarySerializer(many=True, read_only=True)
    attachments = AttachmentSerializer(many=True, read_only=True)
    progress = serializers.SerializerMethodField()

    class Meta:
        model = Module
        fields = [
            "id",
            "title",
            "title_is_custom",
            "drive_folder_id",
            "order",
            "is_hidden",
            "missing_in_drive",
            "progress",
            "lessons",
            "attachments",
        ]
        read_only_fields = fields

    @extend_schema_field(ProgressSerializer)
    def get_progress(self, obj: Module) -> dict:
        counted = [x for x in obj.lessons.all() if not x.is_hidden and not x.missing_in_drive]
        done = [x for x in counted if x.completed]
        return progress_data(
            total=len(counted),
            completed=len(done),
            duration_total=sum(x.duration_seconds or 0 for x in counted),
            duration_completed=sum(x.duration_seconds or 0 for x in done),
            with_duration=sum(1 for x in counted if x.duration_seconds is not None),
        )


class CoursePlanSerializer(serializers.Serializer):
    status = serializers.ChoiceField(choices=planning.PLAN_STATUSES)
    target_date = serializers.DateField(allow_null=True)
    days_left = serializers.IntegerField(
        allow_null=True, help_text="Days until the target date, today included; <= 0 when past."
    )
    lessons_left = serializers.IntegerField()
    seconds_left = serializers.IntegerField(allow_null=True)
    required_lessons_per_day = serializers.FloatField(allow_null=True)
    required_seconds_per_day = serializers.IntegerField(allow_null=True)
    pace_lessons_per_day = serializers.FloatField(help_text="Completions per day, recently.")
    pace_seconds_per_day = serializers.IntegerField(allow_null=True)
    pace_window_days = serializers.IntegerField()
    projected_finish = serializers.DateField(
        allow_null=True, help_text="When the course ends at the recent pace; null with no pace."
    )


class BundleRefSerializer(serializers.Serializer):
    id = serializers.IntegerField()
    title = serializers.CharField()


class CourseSerializer(serializers.ModelSerializer):
    """Expects the with_progress() annotations. `plans` in the context (course id -> plan)
    avoids one query per course in lists."""

    progress = serializers.SerializerMethodField()
    plan = serializers.SerializerMethodField()
    latest_job = serializers.SerializerMethodField()
    thumbnail_url = serializers.SerializerMethodField()
    drive_url = serializers.SerializerMethodField()
    tags = serializers.SlugRelatedField(slug_field="name", many=True, read_only=True)
    new_lessons = serializers.IntegerField(
        read_only=True, help_text="Lessons added by syncs since the last 'seen', not opened."
    )
    bundle = BundleRefSerializer(allow_null=True, read_only=True)
    queued = serializers.SerializerMethodField(
        help_text="In a bundle, never imported and not started yet: waiting for its turn."
    )

    class Meta:
        model = Course
        fields = [
            "id",
            "title",
            "title_is_custom",
            "description",
            "drive_folder_id",
            "drive_name_original",
            "drive_url",
            "thumbnail_url",
            "is_archived",
            "clean_titles",
            "last_imported_at",
            "created_at",
            "tags",
            "target_date",
            "new_lessons",
            "folder_access_lost_at",
            "bundle",
            "bundle_order",
            "queued",
            "progress",
            "plan",
            "latest_job",
        ]
        read_only_fields = fields

    def get_queued(self, obj: Course) -> bool:
        return obj.bundle_id is not None and obj.last_imported_at is None and not self._jobs(obj)

    @staticmethod
    def _jobs(obj: Course) -> list[ImportJob]:
        jobs = getattr(obj, "latest_jobs", None)
        if jobs is None:
            jobs = list(obj.import_jobs.order_by("-created_at")[:1])
        return jobs

    @extend_schema_field(ProgressSerializer)
    def get_progress(self, obj: Course) -> dict:
        return progress_data(
            total=obj.lessons_total,
            completed=obj.lessons_completed,
            duration_total=obj.duration_total,
            duration_completed=obj.duration_completed,
            with_duration=obj.lessons_with_duration,
        )

    @extend_schema_field(CoursePlanSerializer)
    def get_plan(self, obj: Course) -> dict:
        plans = self.context.get("plans")
        plan = plans.get(obj.pk) if plans else None
        return CoursePlanSerializer(plan or planning.plans_for([obj])[obj.pk]).data

    @extend_schema_field(ImportJobSerializer(allow_null=True))
    def get_latest_job(self, obj: Course) -> dict | None:
        jobs = self._jobs(obj)
        if not jobs:
            return None
        jobs[0].fail_if_stale()
        return ImportJobSerializer(jobs[0]).data

    def get_thumbnail_url(self, obj: Course) -> str | None:
        return obj.thumbnail.url if obj.thumbnail else None

    def get_drive_url(self, obj: Course) -> str:
        return DRIVE_FOLDER_URL.format(obj.drive_folder_id)


class CourseDetailSerializer(CourseSerializer):
    modules = ModuleSerializer(many=True, read_only=True)

    class Meta(CourseSerializer.Meta):
        fields = [*CourseSerializer.Meta.fields, "modules"]
        read_only_fields = fields


MAX_TAGS_PER_COURSE = 12


def clean_tag_names(names: list[str]) -> list[str]:
    """Trimmed, single-spaced and without repeats (ignoring case and accents)."""
    result: list[str] = []
    seen: set[str] = set()
    for name in names:
        name = " ".join(name.split())
        key = fold(name)
        if name and key not in seen:
            seen.add(key)
            result.append(name)
    return result


def set_course_tags(course: Course, names: list[str]) -> None:
    """Reuses existing tags (same name ignoring case/accents) and drops unused ones."""
    existing = {fold(tag.name): tag for tag in Tag.objects.all()}
    tags = []
    for name in clean_tag_names(names):
        tag = existing.get(fold(name))
        if tag is None:
            tag = existing[fold(name)] = Tag.objects.create(name=name)
        tags.append(tag)
    course.tags.set(tags)
    Tag.objects.filter(courses__isnull=True).delete()


class CourseUpdateSerializer(serializers.ModelSerializer):
    title = serializers.CharField(
        required=False,
        allow_blank=True,
        max_length=255,
        help_text="Empty string restores the title from the Drive folder name.",
    )
    tags = serializers.ListField(
        child=serializers.CharField(max_length=40, allow_blank=True),
        required=False,
        max_length=MAX_TAGS_PER_COURSE,
        help_text="Replaces the course tags; new names create tags.",
    )

    class Meta:
        model = Course
        fields = ["title", "description", "is_archived", "clean_titles", "tags", "target_date"]

    def update(self, instance: Course, validated_data: dict) -> Course:
        if "tags" in validated_data:
            set_course_tags(instance, validated_data.pop("tags"))
        if "title" in validated_data:
            title = validated_data.pop("title").strip()
            if title:
                instance.title, instance.title_is_custom = title, True
            else:
                instance.title = make_title(
                    instance.drive_name_original or instance.title,
                    is_file=False,
                    clean=validated_data.get("clean_titles", instance.clean_titles),
                    remove=StudyPreferences.load().removal_terms,
                )
                instance.title_is_custom = False
        return super().update(instance, validated_data)


class CourseImportSerializer(serializers.Serializer):
    folder = serializers.CharField(
        help_text="Drive folder link (…/drive/folders/<id>, …?id=<id>) or bare folder id."
    )
    clean_titles = serializers.BooleanField(default=True)

    def validate_folder(self, value: str) -> str:
        folder_id = extract_folder_id(value)
        if not folder_id:
            raise serializers.ValidationError(
                "Link inválido. Cole o link de uma pasta do Google Drive "
                "(drive.google.com/drive/folders/…) ou o ID da pasta."
            )
        return folder_id


class CourseRelinkSerializer(serializers.Serializer):
    folder = serializers.CharField(help_text="Link (or id) of the course's new Drive folder.")

    def validate_folder(self, value: str) -> str:
        return CourseImportSerializer().validate_folder(value)


class CourseImportResponseSerializer(serializers.Serializer):
    course = CourseSerializer()
    job = ImportJobSerializer()


# --- Player and progress (phase 4) -------------------------------------------------------


class LessonProgressSerializer(serializers.ModelSerializer):
    class Meta:
        model = LessonProgress
        fields = [
            "completed",
            "completed_at",
            "last_opened_at",
            "time_on_page_seconds",
            "position_seconds",
            "starred",
            "review_later",
            "difficult",
        ]
        read_only_fields = fields


class LessonMarksSerializer(serializers.Serializer):
    starred = serializers.BooleanField(required=False)
    review_later = serializers.BooleanField(required=False)
    difficult = serializers.BooleanField(required=False)


class MarkedLessonSerializer(serializers.ModelSerializer):
    course_id = serializers.IntegerField(source="module.course_id", read_only=True)
    course_title = serializers.CharField(source="module.course.title", read_only=True)
    module_title = serializers.CharField(source="module.title", read_only=True)
    completed = serializers.BooleanField(source="progress.completed", read_only=True)
    starred = serializers.BooleanField(source="progress.starred", read_only=True)
    review_later = serializers.BooleanField(source="progress.review_later", read_only=True)
    difficult = serializers.BooleanField(source="progress.difficult", read_only=True)
    has_note = serializers.BooleanField(read_only=True)

    class Meta:
        model = Lesson
        fields = [
            "id",
            "title",
            "section",
            "duration_seconds",
            "missing_in_drive",
            "course_id",
            "course_title",
            "module_title",
            "completed",
            "starred",
            "review_later",
            "difficult",
            "has_note",
        ]
        read_only_fields = fields


class RefSerializer(serializers.Serializer):
    id = serializers.IntegerField()
    title = serializers.CharField()


class LessonRefSerializer(serializers.Serializer):
    id = serializers.IntegerField()
    title = serializers.CharField()
    section = serializers.CharField()
    module_title = serializers.CharField(source="module.title")


class LessonDetailSerializer(serializers.ModelSerializer):
    """A lesson for the player. Expects `neighbors` (progress.Neighbors) in the context."""

    embed_url = serializers.SerializerMethodField()
    drive_url = serializers.SerializerMethodField()
    stream_url = serializers.SerializerMethodField(
        help_text=(
            "The video for the app's own <video> player (byte ranges streamed from the Drive). "
            "null when the browser can't play the format or Google isn't connected: use "
            "embed_url."
        )
    )
    course = RefSerializer(source="module.course", read_only=True)
    module = RefSerializer(read_only=True)
    progress = serializers.SerializerMethodField()
    attachments = AttachmentSerializer(many=True, read_only=True)
    module_attachments = AttachmentSerializer(
        source="module.attachments", many=True, read_only=True
    )
    previous = serializers.SerializerMethodField()
    next = serializers.SerializerMethodField()
    position = serializers.SerializerMethodField(
        help_text="1-based position among the playable lessons; null for hidden/missing ones."
    )
    total = serializers.SerializerMethodField(help_text="Playable lessons in the course.")

    class Meta:
        model = Lesson
        fields = [
            "id",
            "title",
            "title_is_custom",
            "drive_file_id",
            "drive_name_original",
            "mime_type",
            "duration_seconds",
            "section",
            "is_hidden",
            "missing_in_drive",
            "embed_url",
            "drive_url",
            "stream_url",
            "course",
            "module",
            "progress",
            "attachments",
            "module_attachments",
            "previous",
            "next",
            "position",
            "total",
        ]
        read_only_fields = fields

    @property
    def _neighbors(self) -> study.Neighbors:
        return self.context["neighbors"]

    def get_embed_url(self, obj: Lesson) -> str:
        return DRIVE_FILE_PREVIEW_URL.format(obj.drive_file_id)

    def get_drive_url(self, obj: Lesson) -> str:
        return DRIVE_FILE_VIEW_URL.format(obj.drive_file_id)

    def get_stream_url(self, obj: Lesson) -> str | None:
        return video.stream_url(obj)

    @extend_schema_field(LessonProgressSerializer)
    def get_progress(self, obj: Lesson) -> dict:
        return LessonProgressSerializer(study.get_progress(obj)).data

    @extend_schema_field(LessonRefSerializer(allow_null=True))
    def get_previous(self, obj: Lesson) -> dict | None:
        lesson = self._neighbors.previous
        return LessonRefSerializer(lesson).data if lesson else None

    @extend_schema_field(LessonRefSerializer(allow_null=True))
    def get_next(self, obj: Lesson) -> dict | None:
        lesson = self._neighbors.next
        return LessonRefSerializer(lesson).data if lesson else None

    @extend_schema_field(serializers.IntegerField(allow_null=True))
    def get_position(self, obj: Lesson) -> int | None:
        return self._neighbors.position

    def get_total(self, obj: Lesson) -> int:
        return self._neighbors.total


class HeartbeatSerializer(serializers.Serializer):
    seconds = serializers.IntegerField(
        min_value=0,
        help_text=(
            "Seconds with the tab visible since the last heartbeat; 0 when the page opens. "
            f"Capped at {study.MAX_HEARTBEAT_SECONDS}."
        ),
    )
    position = serializers.IntegerField(
        min_value=0,
        max_value=study.MAX_POSITION_SECONDS,
        required=False,
        help_text="Seconds into the video in the app's player; resume starts there next time.",
    )


class CourseRefSerializer(serializers.ModelSerializer):
    thumbnail_url = serializers.SerializerMethodField()

    class Meta:
        model = Course
        fields = ["id", "title", "thumbnail_url"]
        read_only_fields = fields

    def get_thumbnail_url(self, obj: Course) -> str | None:
        return obj.thumbnail.url if obj.thumbnail else None


class ContinueLessonSerializer(serializers.ModelSerializer):
    course = CourseRefSerializer(source="module.course", read_only=True)
    module = RefSerializer(read_only=True)
    progress = serializers.SerializerMethodField()

    class Meta:
        model = Lesson
        fields = ["id", "title", "section", "duration_seconds", "course", "module", "progress"]
        read_only_fields = fields

    @extend_schema_field(LessonProgressSerializer)
    def get_progress(self, obj: Lesson) -> dict:
        return LessonProgressSerializer(study.get_progress(obj)).data


class ContinueSerializer(serializers.Serializer):
    lesson = ContinueLessonSerializer(allow_null=True, help_text="Null when everything is done.")
    reason = serializers.ChoiceField(choices=study.CONTINUE_REASONS, allow_null=True)


class StudyPreferencesSerializer(serializers.ModelSerializer):
    reminder_channels = serializers.SerializerMethodField(
        help_text="Reminder channels configured on the server (environment variables)."
    )

    class Meta:
        model = StudyPreferences
        fields = [
            "suggest_completion",
            "suggest_completion_percent",
            "daily_goal_minutes",
            "weekly_goal_minutes",
            "reminder_enabled",
            "reminder_time",
            "reminder_channels",
            "auto_sync",
            "autoplay_next",
            "title_removals",
        ]

    @extend_schema_field(
        serializers.ListField(child=serializers.ChoiceField(choices=["telegram", "email"]))
    )
    def get_reminder_channels(self, obj: StudyPreferences) -> list[str]:
        return configured_channels()


class ReminderTestSerializer(serializers.Serializer):
    sent = serializers.ListField(child=serializers.CharField())
    errors = serializers.DictField(child=serializers.CharField())


# --- Notes, search and stats (phase 5) -----------------------------------------------------

NOTE_MAX_LENGTH = 100_000


class NoteSerializer(serializers.Serializer):
    content = serializers.CharField(
        allow_blank=True, trim_whitespace=False, max_length=NOTE_MAX_LENGTH, help_text="Markdown."
    )
    updated_at = serializers.DateTimeField(
        read_only=True, allow_null=True, help_text="Null when nothing was written yet."
    )
    cards = serializers.IntegerField(
        read_only=True, default=0, help_text="Review cards (P:/R: pairs) in the note."
    )


class SearchCourseSerializer(CourseRefSerializer):
    class Meta(CourseRefSerializer.Meta):
        fields = [*CourseRefSerializer.Meta.fields, "is_archived"]
        read_only_fields = fields


class SearchLessonSerializer(serializers.ModelSerializer):
    course_id = serializers.IntegerField(source="module.course_id", read_only=True)
    course_title = serializers.CharField(source="module.course.title", read_only=True)
    module_title = serializers.CharField(source="module.title", read_only=True)
    completed = serializers.SerializerMethodField()

    class Meta:
        model = Lesson
        fields = [
            "id",
            "title",
            "section",
            "course_id",
            "course_title",
            "module_title",
            "missing_in_drive",
            "completed",
        ]
        read_only_fields = fields

    def get_completed(self, obj: Lesson) -> bool:
        return study.get_progress(obj).completed


class SearchNoteSerializer(serializers.Serializer):
    lesson_id = serializers.IntegerField(source="lesson.id")
    lesson_title = serializers.CharField(source="lesson.title")
    course_id = serializers.IntegerField(source="lesson.module.course_id")
    course_title = serializers.CharField(source="lesson.module.course.title")
    snippet = serializers.CharField(help_text="Plain excerpt of the note around the match.")
    match_start = serializers.IntegerField(help_text="Match offset inside `snippet`.")
    match_length = serializers.IntegerField(help_text="0 when the match couldn't be located.")
    updated_at = serializers.DateTimeField()


class SearchResultsSerializer(serializers.Serializer):
    query = serializers.CharField()
    courses = SearchCourseSerializer(many=True)
    lessons = SearchLessonSerializer(many=True)
    notes = SearchNoteSerializer(many=True)


class StudyDaySerializer(serializers.Serializer):
    date = serializers.DateField()
    study_seconds = serializers.IntegerField()
    completed = serializers.IntegerField()


class RecentDaySerializer(StudyDaySerializer):
    studied = serializers.BooleanField(help_text="Counts towards the streak.")


class StudyStatsSerializer(serializers.Serializer):
    today = serializers.DateField()
    week_start = serializers.DateField(help_text="Monday of the current week.")
    completed_this_week = serializers.IntegerField()
    completed_total = serializers.IntegerField()
    study_seconds_today = serializers.IntegerField()
    study_seconds_this_week = serializers.IntegerField()
    study_seconds_total = serializers.IntegerField()
    daily_goal_minutes = serializers.IntegerField(help_text="0 = no goal.")
    weekly_goal_minutes = serializers.IntegerField(help_text="0 = no goal.")
    streak_days = serializers.IntegerField(
        help_text="Consecutive study days ending today (or yesterday, until today ends)."
    )
    longest_streak_days = serializers.IntegerField()
    studied_today = serializers.BooleanField()
    recent_days = RecentDaySerializer(many=True, help_text="Last 7 days, oldest first.")


class StudyCalendarSerializer(serializers.Serializer):
    start = serializers.DateField(help_text="A Monday, 52 weeks before the current week.")
    end = serializers.DateField(help_text="Today.")
    days_studied = serializers.IntegerField()
    study_seconds = serializers.IntegerField()
    days = StudyDaySerializer(many=True, help_text="Only days with activity, oldest first.")


# --- Spaced repetition, notebook and recap ------------------------------------------------


class CardLessonSerializer(serializers.ModelSerializer):
    course_id = serializers.IntegerField(source="module.course_id", read_only=True)
    course_title = serializers.CharField(source="module.course.title", read_only=True)
    module_title = serializers.CharField(source="module.title", read_only=True)

    class Meta:
        model = Lesson
        fields = ["id", "title", "course_id", "course_title", "module_title"]
        read_only_fields = fields


class ReviewCardSerializer(serializers.ModelSerializer):
    lesson = CardLessonSerializer(read_only=True)

    class Meta:
        model = ReviewCard
        fields = [
            "id",
            "question",
            "answer",
            "due_on",
            "interval_days",
            "repetitions",
            "lapses",
            "last_reviewed_at",
            "lesson",
        ]
        read_only_fields = fields


class ReviewSessionSerializer(serializers.Serializer):
    due = serializers.IntegerField(help_text="Cards due today or earlier.")
    new = serializers.IntegerField(help_text="Due cards never reviewed.")
    total = serializers.IntegerField(help_text="Every card.")
    reviewed_today = serializers.IntegerField()
    next_due_on = serializers.DateField(
        allow_null=True, help_text="Next day after today with cards due."
    )
    cards = ReviewCardSerializer(many=True, help_text="Due cards, the most overdue first.")


class ReviewAnswerSerializer(serializers.Serializer):
    rating = serializers.ChoiceField(choices=cards.RATINGS)


class NotebookLessonSerializer(serializers.Serializer):
    id = serializers.IntegerField()
    title = serializers.CharField()
    section = serializers.CharField()
    drive_url = serializers.CharField(help_text="Drive viewer (accepts ?t=<seconds>s).")
    completed = serializers.BooleanField()
    content = serializers.CharField()
    updated_at = serializers.DateTimeField()


class NotebookModuleSerializer(serializers.Serializer):
    id = serializers.IntegerField()
    title = serializers.CharField()
    lessons = NotebookLessonSerializer(many=True)


class NotebookSerializer(serializers.Serializer):
    course = RefSerializer()
    notes = serializers.IntegerField()
    modules = NotebookModuleSerializer(many=True, help_text="Only modules with notes.")


class RecapLessonSerializer(serializers.Serializer):
    id = serializers.IntegerField()
    title = serializers.CharField()
    seconds = serializers.IntegerField()


class RecapDaySerializer(serializers.Serializer):
    date = serializers.DateField()
    study_seconds = serializers.IntegerField()


class CourseRecapSerializer(serializers.Serializer):
    is_complete = serializers.BooleanField()
    lessons_total = serializers.IntegerField()
    lessons_completed = serializers.IntegerField()
    study_seconds = serializers.IntegerField()
    days_studied = serializers.IntegerField()
    started_on = serializers.DateField(allow_null=True)
    finished_on = serializers.DateField(allow_null=True)
    top_lesson = RecapLessonSerializer(allow_null=True, help_text="Most time on the page.")
    busiest_day = RecapDaySerializer(allow_null=True)
    notes_count = serializers.IntegerField()
    cards_count = serializers.IntegerField()


# --- Organization and backup (phase 6) ----------------------------------------------------

THUMBNAIL_MAX_BYTES = 5 * 1024 * 1024
THUMBNAIL_FORMATS = {"JPEG": "jpg", "PNG": "png", "WEBP": "webp", "GIF": "gif"}


class ItemUpdateSerializer(serializers.Serializer):
    title = serializers.CharField(
        required=False,
        allow_blank=True,
        max_length=500,
        help_text="Empty string restores the title derived from the Drive name.",
    )
    is_hidden = serializers.BooleanField(required=False)


class ReorderSerializer(serializers.Serializer):
    kind = serializers.ChoiceField(choices=[("modules", "Módulos"), ("lessons", "Aulas")])
    parent_id = serializers.IntegerField(help_text="Course id for modules, module id for lessons.")
    ids = serializers.ListField(
        child=serializers.IntegerField(), max_length=5000, help_text="Every child, in order."
    )


class ThumbnailUploadSerializer(serializers.Serializer):
    file = serializers.ImageField(help_text="JPEG, PNG, WebP or GIF, up to 5 MB.")

    def validate_file(self, value: UploadedFile) -> UploadedFile:
        if value.size > THUMBNAIL_MAX_BYTES:
            raise serializers.ValidationError("A imagem precisa ter no máximo 5 MB.")
        if getattr(value.image, "format", None) not in THUMBNAIL_FORMATS:
            raise serializers.ValidationError("Use uma imagem JPEG, PNG, WebP ou GIF.")
        return value


class BackupProgressSerializer(serializers.Serializer):
    completed = serializers.BooleanField()
    completed_at = serializers.DateTimeField(allow_null=True, required=False)
    last_opened_at = serializers.DateTimeField(allow_null=True, required=False)
    time_on_page_seconds = serializers.IntegerField(min_value=0, default=0)
    position_seconds = serializers.IntegerField(min_value=0, default=0)
    starred = serializers.BooleanField(default=False)
    review_later = serializers.BooleanField(default=False)
    difficult = serializers.BooleanField(default=False)


class BackupNoteSerializer(serializers.Serializer):
    content = serializers.CharField(
        allow_blank=True, trim_whitespace=False, max_length=NOTE_MAX_LENGTH
    )
    updated_at = serializers.DateTimeField(allow_null=True, required=False)


class BackupSessionSerializer(serializers.Serializer):
    started_at = serializers.DateTimeField()
    ended_at = serializers.DateTimeField()
    seconds = serializers.IntegerField(min_value=0)


class BackupCardSerializer(serializers.Serializer):
    """The schedule of a reviewed card; the card itself comes back from the note."""

    key = serializers.CharField(max_length=32)
    ease = serializers.FloatField(min_value=cards.MIN_EASE, max_value=10)
    interval_days = serializers.IntegerField(min_value=0, max_value=cards.MAX_INTERVAL_DAYS)
    repetitions = serializers.IntegerField(min_value=0)
    lapses = serializers.IntegerField(min_value=0)
    due_on = serializers.DateField()
    last_reviewed_at = serializers.DateTimeField()


class BackupLessonSerializer(serializers.Serializer):
    drive_file_id = serializers.CharField(max_length=128)
    title = serializers.CharField(allow_blank=True, required=False)
    module = serializers.CharField(allow_blank=True, required=False)
    progress = BackupProgressSerializer(allow_null=True, required=False)
    note = BackupNoteSerializer(allow_null=True, required=False)
    sessions = BackupSessionSerializer(many=True, required=False, default=list)
    cards = BackupCardSerializer(many=True, required=False, default=list)


class BackupCourseSerializer(serializers.Serializer):
    drive_folder_id = serializers.CharField(max_length=128)
    title = serializers.CharField(allow_blank=True)
    tags = serializers.ListField(
        child=serializers.CharField(max_length=40), required=False, default=list
    )
    target_date = serializers.DateField(allow_null=True, required=False)
    lessons = BackupLessonSerializer(many=True)


class BackupSerializer(serializers.Serializer):
    """Structure of the exported JSON; validates a file before anything is restored."""

    format = serializers.ChoiceField(choices=[("curso-platform-backup", "curso-platform-backup")])
    version = serializers.IntegerField(min_value=1, max_value=1)
    exported_at = serializers.DateTimeField(required=False)
    preferences = StudyPreferencesSerializer(required=False, allow_null=True)
    courses = BackupCourseSerializer(many=True)


class BackupUploadSerializer(serializers.Serializer):
    file = serializers.FileField(help_text="JSON exported by GET /api/export.")


class RestoreStatsSerializer(serializers.Serializer):
    lessons_matched = serializers.IntegerField()
    lessons_not_found = serializers.IntegerField()
    progress_updated = serializers.IntegerField()
    notes_restored = serializers.IntegerField()
    sessions_added = serializers.IntegerField()
    cards_restored = serializers.IntegerField()
    preferences_restored = serializers.BooleanField()
    courses_not_found = serializers.ListField(
        child=serializers.CharField(), help_text="Titles of courses not imported here yet."
    )


class AccessCheckSerializer(serializers.Serializer):
    checked = serializers.IntegerField(help_text="Courses whose folder was checked.")
    lost = CourseRefSerializer(many=True, help_text="Courses whose folder can't be read.")


# --- Bundles ("pacotes") -------------------------------------------------------------------------


def _bundle_courses(serializer: serializers.Serializer, bundle: Bundle) -> list[Course]:
    """The bundle's courses, with the with_progress() annotations, from the view's context
    (`courses_by_bundle`: bundle id -> courses in order)."""
    return serializer.context.get("courses_by_bundle", {}).get(bundle.pk, [])


class BundleSerializer(serializers.ModelSerializer):
    thumbnail_url = serializers.SerializerMethodField()
    drive_url = serializers.SerializerMethodField()
    courses_count = serializers.SerializerMethodField()
    courses_imported = serializers.SerializerMethodField(
        help_text="Courses imported at least once (the rest are queued or failed)."
    )
    progress = serializers.SerializerMethodField(help_text="All courses added up.")
    running = serializers.SerializerMethodField(help_text="An import/sync run is going on.")
    tags = serializers.SerializerMethodField(help_text="Every tag of its courses.")

    class Meta:
        model = Bundle
        fields = [
            "id",
            "title",
            "title_is_custom",
            "description",
            "drive_folder_id",
            "drive_name_original",
            "drive_url",
            "thumbnail_url",
            "is_archived",
            "clean_titles",
            "created_at",
            "last_synced_at",
            "courses_count",
            "courses_imported",
            "progress",
            "running",
            "tags",
        ]
        read_only_fields = fields

    def get_thumbnail_url(self, obj: Bundle) -> str | None:
        return obj.thumbnail.url if obj.thumbnail else None

    def get_drive_url(self, obj: Bundle) -> str:
        return DRIVE_FOLDER_URL.format(obj.drive_folder_id)

    def get_courses_count(self, obj: Bundle) -> int:
        return len(_bundle_courses(self, obj))

    def get_courses_imported(self, obj: Bundle) -> int:
        return sum(1 for course in _bundle_courses(self, obj) if course.last_imported_at)

    @extend_schema_field(ProgressSerializer)
    def get_progress(self, obj: Bundle) -> dict:
        courses = _bundle_courses(self, obj)
        return progress_data(
            total=sum(c.lessons_total for c in courses),
            completed=sum(c.lessons_completed for c in courses),
            duration_total=sum(c.duration_total for c in courses),
            duration_completed=sum(c.duration_completed for c in courses),
            with_duration=sum(c.lessons_with_duration for c in courses),
        )

    def get_running(self, obj: Bundle) -> bool:
        from .bundles import is_running

        return is_running(obj)

    @extend_schema_field(serializers.ListField(child=serializers.CharField()))
    def get_tags(self, obj: Bundle) -> list[str]:
        names = {tag.name for course in _bundle_courses(self, obj) for tag in course.tags.all()}
        return sorted(names, key=fold)


class BundleDetailSerializer(BundleSerializer):
    courses = serializers.SerializerMethodField(help_text="In the bundle's order.")

    class Meta(BundleSerializer.Meta):
        fields = [*BundleSerializer.Meta.fields, "courses"]
        read_only_fields = fields

    @extend_schema_field(CourseSerializer(many=True))
    def get_courses(self, obj: Bundle) -> list[dict]:
        return CourseSerializer(_bundle_courses(self, obj), many=True, context=self.context).data


class BundleUpdateSerializer(serializers.Serializer):
    title = serializers.CharField(
        required=False,
        allow_blank=True,
        max_length=255,
        help_text="Empty string restores the title from the Drive folder name.",
    )
    description = serializers.CharField(required=False, allow_blank=True)
    is_archived = serializers.BooleanField(
        required=False, help_text="Archives (or brings back) every course of the bundle too."
    )


class BundleImportResponseSerializer(serializers.Serializer):
    bundle = BundleDetailSerializer()
    created = serializers.IntegerField(help_text="New courses (sub-folders).")
    attached = serializers.IntegerField(help_text="Courses already imported, now in the bundle.")
    loose_videos = serializers.IntegerField(
        help_text="Videos loose in the bundle folder, outside any course folder: left out."
    )
    duplicate_course_id = serializers.IntegerField(
        allow_null=True,
        help_text="This same folder was imported before as a single course (to archive).",
    )
