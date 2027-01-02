"""Photo storage and processing service for Reko forms."""

import asyncio
import io
import logging
import os
import shutil
import uuid
from collections.abc import Iterable
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Literal, NamedTuple

from fastapi import HTTPException, UploadFile
from PIL import Image
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import InstrumentedAttribute

from ..config import get_settings
from ..demo_scope import UNSCOPED
from ..utils.error_codes import CodedHTTPException, ErrorCode
from ..utils.errors import ErrorMessages

logger = logging.getLogger(__name__)

#: Upload read granularity. Small enough that an oversized body is rejected long before it
#: could matter, large enough not to add syscalls to a normal phone photo.
_UPLOAD_CHUNK_BYTES = 64 * 1024

#: Hard bound on decoded image DIMENSIONS, independent of file size.
#:
#: The byte-size limit alone does not protect memory: PNG/WebP compress uniform data extremely
#: well, so a perfectly legal 5 MB file can declare 40000×40000 pixels and expand to several
#: hundred megabytes the moment PIL decodes it — a "decompression bomb". Pillow has a built-in
#: guard for exactly this, but the default (~178 Mpx) is a warning threshold rather than a
#: refusal, and the code below caps only WIDTH, which is applied after the decode has already
#: happened. 50 Mpx comfortably clears any real camera (a 48 MP phone is ~48 Mpx) while keeping
#: the worst case bounded well under the container's 1 GB.
#:
#: The two checks below compare against THIS constant, never against
#: `Image.MAX_IMAGE_PIXELS`. Pillow's guard is a module-level global that any other import can
#: reassign — including to `None`, which disables it outright — so a security check must not
#: read it back out. (It is also typed `int | None`, which is what surfaced the coupling.)
#: Pillow's copy is kept in step so its own warning fires at the same threshold.
MAX_IMAGE_PIXELS = 50_000_000
Image.MAX_IMAGE_PIXELS = MAX_IMAGE_PIXELS

settings = get_settings()

#: Byte cap for a single photo embedded in a PDF export. ReportLab embeds the ORIGINAL
#: file bytes regardless of the drawn size, so an oversized file would balloon the
#: document. The upload pipeline recompresses everything to ≤1920px JPEG, which lands
#: far below this — the cap only catches files that reached the directory some other way.
MAX_EXPORT_PHOTO_BYTES = 10 * 1024 * 1024


class ExportPhoto(NamedTuple):
    """One stored photo resolved for a PDF export.

    ``data`` carries the JPEG bytes when the file was readable; otherwise it is
    ``None`` and ``note`` says why, in the report's language (German). A photo
    problem costs the export one image, never the document.
    """

    source: str  # caption prefix: "Reko" or "Rapport"
    filename: str
    data: bytes | None
    note: str | None
    taken_at: datetime | None  # file mtime = upload time; None when unknown


class PhotoCopyError(Exception):
    """A photo could not be copied to another incident's folder (a merge, R2)."""


class PhotoStorageService:
    """Service for managing Reko form photo uploads."""

    def __init__(self) -> None:
        """Initialize photo storage service."""
        self.photos_dir = Path(settings.photos_dir)
        self.max_size_bytes = settings.max_photo_size_mb * 1024 * 1024
        self.max_photos = settings.max_photos_per_report
        self.allowed_extensions = settings.allowed_photo_extensions

        # Compression settings
        self.max_width = 1920  # Max image width in pixels
        self.quality = 85  # JPEG quality (1-100)
        self.output_format = "JPEG"  # Convert all images to JPEG

    def _inside_photos_dir(self, *parts: str) -> Path:
        """Join ``parts`` under photos_dir and refuse anything that resolves outside it.

        Written as realpath + prefix check on purpose: it is the containment test CodeQL's
        path-injection query recognises, so the analysis sees the same guard a reader does
        (a ``Path.resolve().is_relative_to()`` check was equally correct, but invisible to it
        and kept eight alerts open). The trailing separator stops ``/photos-evil`` from
        passing as ``/photos``.
        """
        base = os.path.realpath(self.photos_dir)
        full = os.path.realpath(os.path.join(base, *parts))
        if not full.startswith(base + os.sep):
            raise HTTPException(status_code=400, detail="Ungültiger Dateipfad")
        return Path(full)

    def _get_incident_dir(self, incident_id: uuid.UUID) -> Path:
        """Get photo directory for incident (creates if needed)."""
        incident_dir = self._inside_photos_dir(str(incident_id))
        incident_dir.mkdir(parents=True, exist_ok=True)
        return incident_dir

    def _validate_file_type(self, content: bytes, filename: str | None = None) -> None:
        """
        Validate an upload: the extension must be allowed and PIL must open and decode it.

        The decode is the content check: a file with an image extension that is not an
        image fails at ``Image.open`` or ``img.load()``.
        """
        # Check extension if filename provided
        if filename:
            ext = Path(filename).suffix.lower()
            if ext not in self.allowed_extensions:
                raise CodedHTTPException(
                    400,
                    ErrorCode.PHOTO_INVALID_EXTENSION,
                    f"Ungültige Dateiendung. Erlaubt: {', '.join(self.allowed_extensions)}",
                    # The configured list, not a hard-coded one: the sentence names what
                    # this station actually accepts («JPG, JPEG, PNG, WEBP»).
                    params={"allowed": ", ".join(e.lstrip(".").upper() for e in self.allowed_extensions)},
                )

        # Validate PIL can open the file (don't use verify() — it's overly strict
        # and rejects images that PIL can otherwise process fine, e.g. some HEIC
        # conversions). The actual processing in save_photo() catches truly broken files.
        try:
            img = Image.open(io.BytesIO(content))
        except Image.DecompressionBombError as e:
            # Pillow's own guard, raised at open() beyond 2x MAX_IMAGE_PIXELS. "Too large" is
            # actionable; the generic "corrupted image" below would send the operator looking
            # for a fault in their camera.
            logger.warning("Rejected decompression bomb at open: %s", e)
            raise CodedHTTPException(413, ErrorCode.PHOTO_TOO_MANY_PIXELS, "Bild zu gross (Pixelmasse).") from None
        except Exception:
            raise CodedHTTPException(400, ErrorCode.PHOTO_INVALID, "Ungültige oder beschädigte Bilddatei") from None

        # Dimensions BEFORE the decode below. `Image.open` only parses the header, so this is
        # the last cheap moment: `img.load()` allocates the full bitmap, and a file that is
        # small on disk can be enormous in memory — 20000x20000 is ~1.6 GB against a 1 GB
        # container limit. Pillow's own guard does not cover the 1x-2x band (it merely warns
        # and decodes anyway), which is precisely the range that fits in a legal-looking file.
        pixels = img.size[0] * img.size[1]
        if pixels > MAX_IMAGE_PIXELS:
            logger.warning("Rejected oversized image: %dx%d", img.size[0], img.size[1])
            raise CodedHTTPException(
                413, ErrorCode.PHOTO_TOO_MANY_PIXELS, f"Bild zu gross ({img.size[0]}×{img.size[1]} Pixel)."
            )

        try:
            img.load()  # Force decode to confirm it's a real image
        except Exception:
            raise CodedHTTPException(400, ErrorCode.PHOTO_INVALID, "Ungültige oder beschädigte Bilddatei") from None

    def _scan_for_malware(self, content: bytes) -> None:
        """
        Hook for virus/malware scanning.

        Currently a placeholder - integrate with ClamAV or similar in production.
        """
        # TODO: Integrate with virus scanning service in production
        # Example: pyclamd.scan_stream(content)

    def _compress_image(self, image: Image.Image) -> bytes:
        """
        Compress and resize image.

        Converts to RGB, resizes if needed, and compresses to JPEG.

        Args:
            image: PIL Image object

        Returns:
            Compressed image bytes
        """
        # Convert to RGB (handles RGBA, grayscale, etc.)
        if image.mode in ("RGBA", "LA", "P"):
            # Create white background for transparency
            background = Image.new("RGB", image.size, (255, 255, 255))
            if image.mode == "P":
                image = image.convert("RGBA")
            background.paste(image, mask=image.split()[-1] if image.mode in ("RGBA", "LA") else None)
            image = background
        elif image.mode != "RGB":
            image = image.convert("RGB")

        # Resize if too large (maintain aspect ratio)
        if image.width > self.max_width:
            ratio = self.max_width / image.width
            new_height = int(image.height * ratio)
            image = image.resize((self.max_width, new_height), Image.Resampling.LANCZOS)

        # Compress to JPEG
        output = io.BytesIO()
        image.save(output, format=self.output_format, quality=self.quality, optimize=True)
        return output.getvalue()

    async def save_photo(
        self,
        incident_id: uuid.UUID,
        file: UploadFile,
        current_photos: list[str] | None,
        prefix: str | None = None,
    ) -> str:
        """
        Save and compress photo for Reko report.

        Args:
            incident_id: Incident UUID
            file: Uploaded file
            current_photos: List of existing photo filenames (or None if empty)
            prefix: How the name starts (`uploaded_photo_prefix`); the rest is random

        Returns:
            Filename of saved photo (UUID.jpg)

        Raises:
            HTTPException: If validation fails or processing errors
        """
        # Validate photo count
        photo_count = len(current_photos) if current_photos else 0
        if photo_count >= self.max_photos:
            raise CodedHTTPException(
                400,
                ErrorCode.PHOTO_LIMIT,
                f"Maximal {self.max_photos} Fotos pro Bericht",
                params={"max": self.max_photos},
            )

        # Read in chunks and stop as soon as the limit is exceeded — 413 Payload Too Large is
        # the semantic match per RFC 9110.
        #
        # This used to be a single `await file.read()` followed by a length check, which meant
        # the limit was enforced only AFTER the entire body was already in memory: a 500 MB
        # upload was faithfully buffered in full and then politely rejected. Against the 1 GB
        # container limit that is an OOM, and an OOM takes the board down for everyone, not
        # just the uploader.
        chunks: list[bytes] = []
        total = 0
        while True:
            chunk = await file.read(_UPLOAD_CHUNK_BYTES)
            if not chunk:
                break
            total += len(chunk)
            if total > self.max_size_bytes:
                raise CodedHTTPException(
                    413,
                    ErrorCode.PHOTO_TOO_LARGE,
                    f"Datei zu gross. Maximal {settings.max_photo_size_mb} MB",
                    params={"max_mb": settings.max_photo_size_mb},
                )
            chunks.append(chunk)
        content = b"".join(chunks)

        # Never the uploaded file's own name: a UUID cannot traverse a path.
        random_name = f"{uuid.uuid4()}.jpg"
        filename = prefix + random_name[len(prefix) :] if prefix else random_name
        incident_dir = self._get_incident_dir(incident_id)
        file_path = incident_dir / filename

        # PIL decode/resize/encode of a multi-MB phone photo blocks the event
        # loop for seconds — freezing every operator request and WebSocket
        # ping. Run validation + compression + disk write in a worker thread
        # (same pattern as the PDF report). HTTPExceptions raised inside the
        # thread propagate normally.
        return await asyncio.to_thread(self._process_and_store, content, file.filename, file_path, filename)

    def _process_and_store(self, content: bytes, original_filename: str | None, file_path: Path, filename: str) -> str:
        """Blocking part of save_photo — must run off the event loop."""
        # Validate file type (extension + MIME type)
        self._validate_file_type(content, original_filename)

        # Scan for malware (placeholder for production integration)
        self._scan_for_malware(content)

        # Process image
        try:
            image = Image.open(io.BytesIO(content))
            # `Image.open` only parses the header, so the declared dimensions are known here
            # BEFORE any pixel data is decoded. Checking now is what makes the bomb cheap to
            # refuse; Pillow's own MAX_IMAGE_PIXELS only *warns* between 1× and 2× the limit,
            # and by the time it raises, the allocation has been attempted.
            pixels = image.size[0] * image.size[1]
            if pixels > MAX_IMAGE_PIXELS:
                logger.warning("Rejected oversized image: %dx%d", image.size[0], image.size[1])
                raise CodedHTTPException(
                    413, ErrorCode.PHOTO_TOO_MANY_PIXELS, f"Bild zu gross ({image.size[0]}×{image.size[1]} Pixel)."
                )
            compressed_data = self._compress_image(image)
        except HTTPException:
            raise  # our own 413 — must not be reclassified as a malformed file below
        except Image.DecompressionBombError as e:
            # Pillow's own guard, which fires at >2x MAX_IMAGE_PIXELS during open(). Same
            # situation as the explicit check above, so it gets the same answer: "too large"
            # is actionable, "corrupted file" would send the operator looking for a problem
            # with their camera. The explicit check still earns its place — between 1x and 2x
            # Pillow only warns and decodes anyway.
            logger.warning("Rejected decompression bomb: %s", e)
            raise CodedHTTPException(413, ErrorCode.PHOTO_TOO_MANY_PIXELS, "Bild zu gross (Pixelmasse).") from e
        except Exception as e:
            logger.warning("Failed to process image: %s", e)
            raise CodedHTTPException(400, ErrorCode.PHOTO_INVALID, ErrorMessages.INVALID_FILE) from e

        with open(file_path, "wb") as f:
            f.write(compressed_data)

        return filename

    def store_seed_photo(self, incident_id: uuid.UUID, source: Path) -> str:
        """Write a bundled illustration for the demo seed: a processed JPEG under the seed's
        reserved name (`seed_photo_name`). Returns the filename for `photos_json`."""
        filename = seed_photo_name(incident_id)
        with Image.open(source) as image:
            data = self._compress_image(image)
        (self._get_incident_dir(incident_id) / filename).write_bytes(data)
        return filename

    def copy_photos(self, from_incident_id: uuid.UUID, to_incident_id: uuid.UUID, filenames: list[str]) -> int:
        """Copy photo files from one incident's directory to another's (a merge, R2).

        COPY, never move: the database half of a merge can still roll back, and a
        photo that exists twice costs a few hundred KB while one that exists
        nowhere costs the record. A file already there is left alone unless it is
        shorter than the source; a missing source is skipped (and logged) — the row
        keeps its filename either way. Returns how many files were copied. A file
        that could not be written raises ``PhotoCopyError`` — the merge then rolls
        back rather than leaving a report whose photos exist only on the hidden card
        (R2 review).

        Each copy goes to a ``.part`` sibling and is renamed into place, so a disk
        that fills mid-copy leaves no truncated photo for a retried merge to take
        as done (hunt 2026-11-24); a short copy left by an older build is redone.
        """
        copied = 0
        for name in filenames:
            if not isinstance(name, str) or not name:
                continue
            try:
                source = self._inside_photos_dir(str(from_incident_id), name)
                if not source.is_file():
                    logger.warning("Photo %s of incident %s missing; not copied", name, from_incident_id)
                    continue
                self._get_incident_dir(to_incident_id)
                target = self._inside_photos_dir(str(to_incident_id), name)
                # Only a SHORTER target is redone (a copy cut off mid-way); a complete one is
                # kept – also when the source is the short one (undoing an old merge).
                if target.is_file() and target.stat().st_size >= source.stat().st_size:
                    continue
                partial = target.with_name(target.name + ".part")
                try:
                    shutil.copy2(source, partial)
                    partial.replace(target)
                finally:
                    partial.unlink(missing_ok=True)
                copied += 1
            except (OSError, HTTPException) as exc:
                logger.exception("Could not copy photo %s from %s to %s", name, from_incident_id, to_incident_id)
                raise PhotoCopyError(name) from exc
        return copied

    def store_synced_photo(self, incident_id: uuid.UUID, filename: str, content: bytes) -> bool:
        """Keep a photo another KP Rück system already processed (the standby sync), as it is.

        The name is checked as for reading; a file that is already there is left alone.
        Returns whether it was written.
        """
        if self.get_photo_path(incident_id, filename) is not None:
            return False
        # Processed photos are JPEG and far below the upload limit; anything else did not
        # come out of a KP Rück and is not kept, sync token or not.
        if len(content) > self.max_size_bytes:
            raise HTTPException(status_code=413, detail="Bild zu gross.")
        if not content.startswith(b"\xff\xd8\xff"):
            raise HTTPException(status_code=400, detail="Kein JPEG.")
        self._get_incident_dir(incident_id)
        target = self._inside_photos_dir(str(incident_id), filename)
        partial = target.with_suffix(".part")
        partial.write_bytes(content)
        partial.replace(target)
        return True

    def upload_times(self, incident_id: uuid.UUID) -> dict[str, datetime]:
        """When each photo of this Einsatz was uploaded, by its file name."""
        folder = self._inside_photos_dir(str(incident_id))
        if not folder.is_dir():
            return {}
        return {
            file.name: datetime.fromtimestamp(file.stat().st_mtime, tz=UTC)
            for file in folder.iterdir()
            if file.suffix == ".jpg"
        }

    def get_photo_path(self, incident_id: uuid.UUID, filename: str) -> Path | None:
        """
        Get full path to photo file with path traversal protection.

        SECURITY: Validates filename to prevent directory traversal attacks.

        Args:
            incident_id: Incident UUID
            filename: Photo filename

        Returns:
            Path object if file exists, None otherwise

        Raises:
            HTTPException: If filename contains path traversal sequences
        """
        import re

        # Validate filename doesn't contain path traversal sequences
        if "/" in filename or "\\" in filename or ".." in filename:
            raise HTTPException(status_code=400, detail="Ungültiger Dateiname")

        # Ensure filename matches expected pattern (UUID.jpg)
        if not re.match(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jpg$", filename):
            raise HTTPException(status_code=400, detail="Ungültiger Dateiname")

        # Ensure the resolved path is within photos_dir (prevents traversal)
        file_path = self._inside_photos_dir(str(incident_id), filename)

        return file_path if file_path.exists() else None

    def load_export_photo(self, incident_id: uuid.UUID, filename: str, source: str) -> ExportPhoto:
        """Resolve one stored photo for a PDF export (blocking — run off the event loop).

        Never raises: a missing, unreadable or oversized file comes back as an
        :class:`ExportPhoto` whose ``note`` explains the gap, so the exports can
        print a small line instead of failing.
        """
        try:
            path = self.get_photo_path(incident_id, filename)
        except HTTPException:
            # A filename that fails the UUID.jpg / traversal checks cannot be a stored
            # photo of ours — for an export that is the same situation as a missing file.
            path = None
        if path is None:
            return ExportPhoto(source, filename, None, f"Foto fehlt: {filename}", None)
        try:
            stat = path.stat()
            if stat.st_size > MAX_EXPORT_PHOTO_BYTES:
                return ExportPhoto(source, filename, None, f"Foto zu gross für Export: {filename}", None)
            taken_at = datetime.fromtimestamp(stat.st_mtime, tz=UTC)
            return ExportPhoto(source, filename, path.read_bytes(), None, taken_at)
        except OSError:
            return ExportPhoto(source, filename, None, f"Foto fehlt: {filename}", None)

    def delete_photo(self, incident_id: uuid.UUID, filename: str) -> bool:
        """
        Delete photo file from disk.

        Args:
            incident_id: Incident UUID
            filename: Photo filename

        Returns:
            True if deleted, False if file didn't exist
        """
        file_path = self.get_photo_path(incident_id, filename)

        if file_path is not None:
            file_path.unlink()

            # Clean up empty incident directory
            incident_dir = file_path.parent
            if incident_dir.is_dir() and not any(incident_dir.iterdir()):
                incident_dir.rmdir()

            return True

        return False

    def delete_incident_photos(self, incident_ids: Iterable[uuid.UUID]) -> None:
        """Remove the photo directories of Einsätze that are gone (an Ereignis deleted for good,
        crud/events.py; the demo's Ereignisse of a visitor who is away, api/health.py). Best effort: a missing directory is fine."""
        for incident_id in incident_ids:
            shutil.rmtree(self._inside_photos_dir(str(incident_id)), ignore_errors=True)


# Singleton instance
photo_storage = PhotoStorageService()

#: The demo's photo ceiling: per file, and per table across the whole demo.
DEMO_MAX_PHOTO_BYTES = 1 * 1024 * 1024
DEMO_MAX_PHOTOS = 15
#: The demo seed's Reko illustrations are named UUIDv5 (`seed_photo_name`); uploads are
#: always UUIDv4 (`save_photo`, `uploaded_photo_prefix`). Both pass the `UUID.jpg` rule in `get_photo_path`.
SEED_PHOTO_NAMESPACE = uuid.UUID("5f0c6b7e-3a52-4d1e-9c8a-2b7d0e4f1a63")


def seed_photo_name(incident_id: uuid.UUID) -> str:
    """The reserved filename of the one illustration the demo seed writes for an incident."""
    return f"{uuid.uuid5(SEED_PHOTO_NAMESPACE, str(incident_id))}.jpg"


def uploaded_photo_prefix(
    report: Literal["reko", "rapport"], incident_id: uuid.UUID, client_photo_id: uuid.UUID | None
) -> str | None:
    """How the filename of an upload starts that carries the client's own id for the photo; None without one.

    The same photo sent again (its answer got lost) has the same start, so a caller that finds
    it in the report's list (`listed_photo`), under the report's lock, answers that photo instead
    of storing a second one. The rest of the name is random: each attempt writes a file of its
    own, which the late clean-up of another attempt or of a delete cannot remove. It is the
    first half of a UUID because every reader takes only `UUID.jpg` (`get_photo_path`, also on a
    standby box with an older version).
    `incident_id` is the one the client addressed, not the card a merge moved the report to: the
    start must stay the same across the merge.
    """
    if client_photo_id is None:
        return None
    digest = uuid.uuid5(client_photo_id, f"{report}/{incident_id}")
    # Marked as version 4: version 5 is the seed's, which the demo's cap does not count.
    return str(uuid.UUID(bytes=digest.bytes, version=4))[:19]


def listed_photo(photos: list[str] | None, prefix: str | None) -> str | None:
    """The photo of `photos` whose name starts with `prefix` (`uploaded_photo_prefix`), if any."""
    return next((name for name in photos or [] if prefix and name.startswith(prefix)), None)


async def enforce_demo_photo_limits(
    db: AsyncSession,
    file: UploadFile,
    photos_column: InstrumentedAttribute[list[Any] | None],
    prefix: str | None = None,
) -> None:
    """The demo's 1 MB / 15 photos cap, shared by the Reko form and `/feld` uploads.

    Call before saving; `photos_column` is the JSONB list the upload lands in
    (`RekoReport.photos_json` or `SchadenplatzReport.photos_json`). No-op outside
    the demo. It counts files, not list entries: a follow-up Reko draft repeats the
    filenames of the report it copies (`crud.reko.get_or_create_reko_report`), so
    one file per incident counts once. The seed's illustrations (UUIDv5, see
    `seed_photo_name`) do not count, so sandboxes leave the visitors' budget alone.
    A photo a report lists already under this `prefix` (`uploaded_photo_prefix`) is no new one.
    """
    if not settings.demo_mode:
        return

    contents = await file.read()
    if len(contents) > DEMO_MAX_PHOTO_BYTES:
        raise CodedHTTPException(403, ErrorCode.PHOTO_DEMO_TOO_LARGE, "Demo-Modus: Maximale Dateigrösse 1MB.")
    await file.seek(0)

    model = photos_column.class_
    filename = func.jsonb_array_elements_text(photos_column).label("filename")
    files = select(model.incident_id, filename).distinct().subquery()
    # Character 15 of a UUID is its version digit.
    # The cap guards the whole demo's disk, so it counts every visitor's photos.
    uploads = (
        select(func.count())
        .select_from(files)
        .where(func.substr(files.c.filename, 15, 1) != "5")
        .execution_options(**UNSCOPED)
    )
    total = await db.scalar(uploads) or 0
    if total >= DEMO_MAX_PHOTOS:
        if prefix and await db.scalar(select(files.c.filename).where(files.c.filename.startswith(prefix)).limit(1)):
            return
        raise CodedHTTPException(
            403, ErrorCode.PHOTO_DEMO_LIMIT, f"Demo-Modus: Maximale Anzahl Fotos ({DEMO_MAX_PHOTOS}) erreicht."
        )
