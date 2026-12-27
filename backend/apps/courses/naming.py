"""Pure helpers for Drive names: folder-link parsing, natural sort and title cleanup."""

import re
import unicodedata
from collections.abc import Sequence

_ID = r"[A-Za-z0-9_-]{10,}"
_FOLDER_LINK_PATTERNS = [
    re.compile(rf"/folders/({_ID})"),  # /drive/folders/<id>, /drive/u/0/folders/<id>
    re.compile(rf"[?&]id=({_ID})"),  # /open?id=<id>, /folderview?id=<id>
]
_RAW_ID = re.compile(rf"^{_ID}$")

VIDEO_EXTENSIONS = {
    ".mp4",
    ".mkv",
    ".mov",
    ".avi",
    ".webm",
    ".m4v",
    ".wmv",
    ".flv",
    ".mpg",
    ".mpeg",
}
# Extensions start with a letter, so "Aula 1.2" keeps its ".2".
_EXTENSION = re.compile(r"\.[A-Za-z][A-Za-z0-9]{0,4}$")
_TOKENS = re.compile(r"(\d+)")
_SPACES = re.compile(r"\s+")
# "01 - 01 - Intro" / "01. 01 - Intro" -> "01 - Intro". Deliberately conservative: both
# copies must be followed by a separator, so "1.1 Intro", "1_1_Intro" (hierarchical numbering)
# and "10 - 10 Anos" (a title starting with a number) are left alone.
_DUPLICATED_PREFIX = re.compile(r"^(\d+)\s*[-.)]?\s+\1\s*[-.)]\s+")


def extract_folder_id(value: str) -> str | None:
    """Accepts a Drive folder link (`/folders/<id>`, `?id=<id>`) or a bare id."""
    value = (value or "").strip()
    if not value:
        return None
    if _RAW_ID.match(value):
        return value
    if "drive.google.com" not in value and "docs.google.com" not in value:
        return None
    for pattern in _FOLDER_LINK_PATTERNS:
        if match := pattern.search(value):
            return match.group(1)
    return None


def _fold(text: str) -> str:
    decomposed = unicodedata.normalize("NFKD", text)
    return "".join(c for c in decomposed if not unicodedata.combining(c)).casefold()


def natural_key(name: str) -> tuple:
    """`Aula 2` < `Aula 10`, `01 - x` < `2 - y`, accent/case-insensitive."""
    parts = _TOKENS.split(_fold(name).strip())
    return tuple((0, int(p), "") if p.isdigit() else (1, 0, p) for p in parts if p != "")


def path_key(path: list[str]) -> tuple:
    return tuple(natural_key(part) for part in path)


def strip_extension(name: str) -> str:
    return _EXTENSION.sub("", name).strip() or name


def fold_name(name: str) -> str:
    """Comparable name: no accents or case, "_" as a space, single spaces."""
    return _SPACES.sub(" ", _fold(name).replace("_", " ")).strip()


def stem_key(name: str) -> str:
    """Comparable base name, used to pair attachments with the video of the same name."""
    return fold_name(strip_extension(name))


def clean_title(name: str, *, is_file: bool) -> str:
    title = strip_extension(name) if is_file else name.strip()
    title = _DUPLICATED_PREFIX.sub(lambda m: f"{m.group(1)} - ", title, count=1)
    title = title.replace("_", " ")
    title = _SPACES.sub(" ", title).strip()
    return title or name


def make_title(name: str, *, is_file: bool, clean: bool, remove: Sequence[str] = ()) -> str:
    """`remove`: terms to drop from the title (StudyPreferences.removal_terms), such as a
    channel name a re-uploader appended to every file."""
    title = (
        clean_title(name, is_file=is_file)
        if clean
        else (strip_extension(name) if is_file else name)
    )
    return remove_terms(title, remove)


# What's left dangling around a removed term: "Aula 5 - Linux - " -> "Aula 5 - Linux".
_EDGE_SEPARATORS = " \t-\u2013\u2014|:_,;\u00b7\u2022"  # en/em dashes, middle dot, bullet
_REPEATED_SEPARATORS = re.compile(r"\s*([-\u2013\u2014|])(?:\s*[-\u2013\u2014|])+\s*")
_EMPTY_BRACKETS = re.compile(r"\(\s*\)|\[\s*\]|\{\s*\}")


def _fold_with_positions(text: str) -> tuple[str, list[int]]:
    """Folded text and, for each folded char, the index of the original char it came from."""
    chars: list[str] = []
    positions: list[int] = []
    for index, char in enumerate(text):
        for part in unicodedata.normalize("NFKD", char):
            if unicodedata.combining(part):
                continue
            folded = part.casefold()
            chars.append(folded)
            positions.extend([index] * len(folded))
    return "".join(chars), positions


def remove_terms(text: str, terms: Sequence[str]) -> str:
    """Drops every occurrence of the terms, ignoring case and accents, then the spaces,
    separators and empty brackets left behind. A title that would end up empty stays."""
    if not text or not terms:
        return text
    folded, positions = _fold_with_positions(text)
    drop = [False] * len(text)
    for term in terms:
        needle = _fold(term).strip()
        if not needle:
            continue
        start = folded.find(needle)
        while start != -1:
            end = start + len(needle)
            for index in range(positions[start], positions[end - 1] + 1):
                drop[index] = True
            start = folded.find(needle, end)
    if not any(drop):
        return text
    result = "".join(char for char, dropped in zip(text, drop, strict=True) if not dropped)
    result = _EMPTY_BRACKETS.sub(" ", result)
    result = _REPEATED_SEPARATORS.sub(r" \1 ", result)
    result = _SPACES.sub(" ", result).strip(_EDGE_SEPARATORS)
    return result or text


def is_video(mime_type: str, name: str) -> bool:
    if mime_type.startswith("video/"):
        return True
    # Some uploads (e.g. .mkv) are reported as octet-stream.
    match = _EXTENSION.search(name)
    return (
        mime_type in {"application/octet-stream", ""}
        and match is not None
        and match.group(0).lower() in VIDEO_EXTENSIONS
    )
