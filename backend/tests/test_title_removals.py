"""Unwanted terms removed from titles: on import/sync, right away when the list changes, and
by the migration that started the list."""

import pytest
from django.db import connection
from django.db.migrations.executor import MigrationExecutor

from apps.courses.models import Attachment, Course, Lesson, Module, StudyPreferences
from apps.courses.naming import make_title, remove_terms
from tests.fakes import FakeDrive

TERMS = ("Catálogo Telegram", "@listagemcursos", "@mestredoscursoss")
SIGNATURE = "Catálogo Telegram @listagemcursos @mestredoscursoss"


@pytest.mark.parametrize(
    ("title", "expected"),
    [
        (
            f"05. Aula 5 - Usuários e Permissões no Linux - {SIGNATURE}",
            "05. Aula 5 - Usuários e Permissões no Linux",
        ),
        ("Aula 1 (Catalogo telegram @ListagemCursos @mestredoscursoss)", "Aula 1"),
        ("@mestredoscursoss - Introdução", "Introdução"),
        ("Aula 2 | catálogo TELEGRAM @listagemcursos | Parte 1", "Aula 2 | Parte 1"),
        ("Aula normal", "Aula normal"),
        (SIGNATURE, SIGNATURE),  # nothing would be left: the title stays
    ],
)
def test_remove_terms(title, expected):
    assert remove_terms(title, TERMS) == expected


def test_make_title_removes_after_cleaning():
    name = f"03 - Aula_de_Linux - {SIGNATURE}.mp4"

    assert make_title(name, is_file=True, clean=True, remove=TERMS) == "03 - Aula de Linux"
    assert make_title(name, is_file=True, clean=False, remove=TERMS) == "03 - Aula_de_Linux"
    assert make_title(name, is_file=True, clean=True) == f"03 - Aula de Linux - {SIGNATURE}"


@pytest.mark.django_db
def test_import_and_sync_never_save_the_terms(auth_client, google_connected, fake_drive: FakeDrive):
    StudyPreferences.objects.update_or_create(pk=1, defaults={"title_removals": "\n".join(TERMS)})
    root = fake_drive.folder("rootsig0000001", f"Curso de Linux - {SIGNATURE}")
    module = fake_drive.folder("mod-sig", f"Módulo 1 - {SIGNATURE}", root)
    part = fake_drive.folder("part-sig", f"Parte 1 {SIGNATURE}", module)
    fake_drive.file("v-sig", f"01 - Aula - {SIGNATURE}.mp4", part)
    fake_drive.file("pdf-sig", f"Apostila - {SIGNATURE}.pdf", module, mime="application/pdf")

    auth_client.post("/api/courses/import", {"folder": "rootsig0000001"}, format="json")

    lesson = Lesson.objects.get()
    assert Course.objects.get().title == "Curso de Linux"
    assert Module.objects.get().title == "Módulo 1"
    assert (lesson.section, lesson.title) == ("Parte 1", "01 - Aula")
    assert Attachment.objects.get().title == "Apostila"


@pytest.mark.django_db
def test_changing_the_list_cleans_saved_titles_but_not_edited_ones(auth_client):
    course = Course.objects.create(title=f"Curso - {SIGNATURE}", drive_folder_id="c-sig")
    module = Module.objects.create(course=course, title=f"Módulo - {SIGNATURE}")
    common = dict(module=module, mime_type="video/mp4", drive_name_original="x.mp4")
    plain = Lesson.objects.create(
        drive_file_id="l1", title=f"Aula 1 - {SIGNATURE}", section=f"Parte {SIGNATURE}", **common
    )
    edited = Lesson.objects.create(
        drive_file_id="l2", title=f"Minha aula {SIGNATURE}", title_is_custom=True, **common
    )

    response = auth_client.patch(
        "/api/preferences", {"title_removals": "\n".join(TERMS) + "\n\n"}, format="json"
    )

    assert response.status_code == 200
    assert response.json()["title_removals"] == "\n".join(TERMS)  # trimmed
    plain.refresh_from_db()
    edited.refresh_from_db()
    course.refresh_from_db()
    module.refresh_from_db()
    assert (course.title, module.title) == ("Curso", "Módulo")
    assert (plain.title, plain.section) == ("Aula 1", "Parte")
    assert edited.title == f"Minha aula {SIGNATURE}"


@pytest.mark.django_db(transaction=True)
def test_migration_starts_the_list_and_cleans_existing_titles():
    before = [("courses", "0007_bundles")]
    after = [("courses", "0008_title_removals")]
    executor = MigrationExecutor(connection)
    try:
        executor.migrate(before)
        apps = executor.loader.project_state(before).apps
        course = apps.get_model("courses", "Course").objects.create(
            title=f"Curso {SIGNATURE}", drive_folder_id="mig-sig"
        )
        module = apps.get_model("courses", "Module").objects.create(course=course, title="M")
        apps.get_model("courses", "Lesson").objects.create(
            module=module,
            drive_file_id="mig-l1",
            drive_name_original="a.mp4",
            mime_type="video/mp4",
            title=f"05. Aula 5 - Linux - {SIGNATURE}",
        )

        executor = MigrationExecutor(connection)
        executor.migrate(after)
        apps = executor.loader.project_state(after).apps

        preferences = apps.get_model("courses", "StudyPreferences").objects.get(pk=1)
        assert preferences.title_removals.splitlines() == list(TERMS)
        assert apps.get_model("courses", "Lesson").objects.get().title == "05. Aula 5 - Linux"
        assert apps.get_model("courses", "Course").objects.get().title == "Curso"
    finally:
        executor = MigrationExecutor(connection)
        executor.migrate(executor.loader.graph.leaf_nodes())
