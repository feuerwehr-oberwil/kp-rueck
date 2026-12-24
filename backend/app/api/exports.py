"""Export API endpoints for audit and payment processing."""

import asyncio
import re
import uuid
from datetime import UTC, datetime
from io import BytesIO
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Request, status
from fastapi.responses import StreamingResponse
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..auth.dependencies import CurrentEditor
from ..database import get_db
from ..logging_config import get_logger
from ..middleware.rate_limit import RateLimits, limiter
from ..models import AuditLog, Event
from ..services.audit_export_service import (
    EventReportData,
    collect_event_report_data,
    export_event_audit_excel,
    get_safe_filename,
)
from ..services.branding import get_report_logo
from ..services.excel_import_export import export_einsaetze_excel
from ..services.lageblatt_service import build_lageblatt_pdf
from ..services.pdf_report_service import build_event_report_pdf
from ..services.photo_storage import ExportPhoto, photo_storage
from ..services.rapport_rows import LOCAL_TZ
from ..services.settings import FIRESTATION_NAME, HOME_CITY, KOMMANDANT_NAME, read
from ..utils.answers import NO_EVENT, refusals
from ..utils.errors import ErrorMessages

logger = get_logger(__name__)


# The downloads say what they are, so the contract does not list them as JSON.
_XLSX: dict[int | str, dict[str, Any]] = {
    200: {
        "content": {
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": {
                "schema": {"type": "string", "format": "binary"}
            }
        }
    }
}
_PDF: dict[int | str, dict[str, Any]] = {
    200: {"content": {"application/pdf": {"schema": {"type": "string", "format": "binary"}}}}
}

router = APIRouter(prefix="/exports", tags=["exports"])


def _file_stamp(fmt: str) -> str:
    """The moment of the export for a file name, in station time like the pages in the file.
    In UTC a Lageblatt drawn at 00:30 was named with yesterday's date and «2330», while its
    page says «Stand 00:30 Uhr»."""
    return datetime.now(LOCAL_TZ).strftime(fmt)


# Umlaut transliteration for ASCII-safe report filenames.
_UMLAUT_MAP = str.maketrans(
    {
        "ä": "ae",
        "ö": "oe",
        "ü": "ue",
        "Ä": "ae",
        "Ö": "oe",
        "Ü": "ue",
        "ß": "ss",
    }
)


def slugify_event_name(name: str) -> str:
    """ASCII-slugify an event name for a report filename.

    Lowercase, transliterate umlauts (ä→ae, ö→oe, ü→ue, ß→ss), map any remaining
    non-alphanumeric run to a single ``-`` and trim leading/trailing dashes.
    """
    lowered = name.lower().translate(_UMLAUT_MAP)
    slug = re.sub(r"[^a-z0-9]+", "-", lowered).strip("-")
    return slug or "ereignis"


def _collect_report_photos(data: EventReportData) -> dict[uuid.UUID, list[ExportPhoto]]:
    """Load every Reko/Rapport photo of the event off disk, keyed by incident.

    Blocking file I/O — run via ``asyncio.to_thread``, like the PDF builders that
    consume the result. A Reko resubmission carries the previous report's
    ``photos_json`` forward, so the same filename can sit on several reports of one
    incident — deduped here so no photo prints twice. Problems (missing file, over
    the size cap) come back as note-only entries; nothing here ever raises.
    """
    photos: dict[uuid.UUID, list[ExportPhoto]] = {}
    seen: set[tuple[uuid.UUID, str]] = set()

    def add(
        incident_id: uuid.UUID, filenames: list[str] | None, source: str, *, shown_under: uuid.UUID | None = None
    ) -> None:
        for name in filenames or []:
            if (incident_id, name) in seen:
                continue
            seen.add((incident_id, name))
            photos.setdefault(shown_under or incident_id, []).append(
                photo_storage.load_export_photo(incident_id, name, source)
            )

    for reko in data.reko_reports:
        add(reko.incident_id, reko.photos_json, "Reko")
    for rapport in data.schadenplatz_reports:
        add(rapport.incident_id, rapport.photos_json, "Rapport")
    # A merged card's own Rapport: its files are in ITS folder, shown under the card it went into.
    for survivor_id, merged in data.merged_rapports.items():
        for merged_inc, rapport in merged:
            label = f"Rapport #{merged_inc.number}" if merged_inc.number else "Rapport"
            add(merged_inc.id, rapport.photos_json, label, shown_under=survivor_id)
    return photos


@router.post(
    "/events/{event_id}/audit",
    response_class=StreamingResponse,
    responses=_XLSX
    | refusals({404: "The Ereignis, or an Einsatz of the selection, does not exist.", 500: "The export failed."}),
)
@limiter.limit(RateLimits.EXPORT)
async def export_event_audit(
    request: Request,
    event_id: uuid.UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: CurrentEditor,  # Only editors can export
) -> StreamingResponse:
    """
    Export complete event audit data for payment processing.

    Returns an Excel workbook with comprehensive audit data including:
    - Sheet 1: Event overview with summary counts
    - Sheet 2: All incidents with timestamps
    - Sheet 3: Personnel assignments (current + historical)
    - Sheet 4: Vehicle assignments (current + historical)
    - Sheet 5: Material assignments (current + historical)
    - Sheet 6: Status transition history
    - Sheet 7: Reko reports

    Unlike a simple export which only shows currently-assigned resources,
    this export includes the full assignment history with timestamps showing
    when each resource was assigned and released.

    All timestamps are in ISO 8601 format with timezone.

    Args:
        event_id: UUID of the event to export

    Returns:
        StreamingResponse with Excel file

    Raises:
        404: Event not found
        500: Export generation failed
    """
    # Verify event exists
    event_result = await db.execute(select(Event).where(Event.id == event_id))
    event = event_result.scalar_one_or_none()

    if not event:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=ErrorMessages.EVENT_NOT_FOUND)

    try:
        # Generate audit export
        excel_buffer, metadata = await export_event_audit_excel(db, event_id, current_user)

        # Create audit log entry
        audit_entry = AuditLog(
            user_id=current_user.id,
            action_type="audit_export",
            resource_type="event",
            resource_id=event_id,
            changes_json=metadata,
            timestamp=datetime.now(UTC),
        )
        db.add(audit_entry)

        # Generate filename
        event_name_safe = get_safe_filename(event.name)
        filename = f"audit_{event_name_safe}_{_file_stamp('%Y%m%d_%H%M%S')}.xlsx"

        return StreamingResponse(
            excel_buffer,
            media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            headers={"Content-Disposition": f'attachment; filename="{filename}"'},
        )

    except ValueError:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=ErrorMessages.INCIDENT_NOT_FOUND) from None

    except Exception as e:
        # Log error with full details
        logger.error("Audit export generation failed for event %s: %s", event_id, e, exc_info=True)
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail=ErrorMessages.EXPORT_FAILED
        ) from e


@router.get(
    "/events/{event_id}/report",
    response_class=StreamingResponse,
    responses=_PDF
    | refusals({404: "The Ereignis, or an Einsatz of the selection, does not exist.", 500: "The export failed."}),
)
@limiter.limit(RateLimits.EXPORT)
async def export_event_report(
    request: Request,
    event_id: uuid.UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: CurrentEditor,  # Only editors can export
) -> StreamingResponse:
    """
    Generate a presentable PDF after-action report (Einsatztagebuch) for an event.

    Unlike the Excel audit export (built for billing), this is a formatted debrief
    /handover document: cover block, summary counts, an incident overview table and
    per-incident detail sections (description, contact, flags, assignments, status
    timeline, reko summaries).

    Args:
        event_id: UUID of the event to report on

    Returns:
        StreamingResponse with a PDF file (``application/pdf``).

    Raises:
        404: Event not found
        500: Report generation failed
    """
    # Verify event exists (mirror the audit endpoint's 404 handling).
    event_result = await db.execute(select(Event).where(Event.id == event_id))
    event = event_result.scalar_one_or_none()

    if not event:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=ErrorMessages.EVENT_NOT_FOUND)

    try:
        # Gather data (async, DB-bound) then render the PDF off the event loop
        # (reportlab is synchronous and CPU-bound).
        data = await collect_event_report_data(db, event_id)
        home_city = await read(db, HOME_CITY)
        station_name = await read(db, FIRESTATION_NAME)
        kommandant = await read(db, KOMMANDANT_NAME)
        logo = await get_report_logo(db)
        photos = await asyncio.to_thread(_collect_report_photos, data)
        pdf_bytes = await asyncio.to_thread(
            build_event_report_pdf,
            data,
            current_user.username,
            home_city,
            logo,
            photos,
            station_name,
            kommandant,
        )

        # Audit-log the export (same pattern as the Excel export).
        audit_entry = AuditLog(
            user_id=current_user.id,
            action_type="report_export",
            resource_type="event",
            resource_id=event_id,
            changes_json={
                "exported_at": datetime.now(UTC).isoformat(),
                "incident_count": len(data.incidents),
                "format": "pdf",
            },
            timestamp=datetime.now(UTC),
        )
        db.add(audit_entry)

        date_str = _file_stamp("%Y-%m-%d")
        filename = f"einsatztagebuch-{slugify_event_name(event.name)}-{date_str}.pdf"

        return StreamingResponse(
            BytesIO(pdf_bytes),
            media_type="application/pdf",
            headers={"Content-Disposition": f'attachment; filename="{filename}"'},
        )

    except ValueError:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=ErrorMessages.INCIDENT_NOT_FOUND) from None

    except Exception as e:
        logger.error("Report export generation failed for event %s: %s", event_id, e, exc_info=True)
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail=ErrorMessages.EXPORT_FAILED
        ) from e


@router.get(
    "/events/{event_id}/lageblatt",
    response_class=StreamingResponse,
    responses=_PDF | refusals({404: NO_EVENT, 500: "The export failed."}),
)
@limiter.limit(RateLimits.EXPORT)
async def export_event_lageblatt(
    request: Request,
    event_id: uuid.UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: CurrentEditor,
) -> StreamingResponse:
    """
    Generate the Lageblatt PDF — the paper-fallback snapshot of the current board.

    One row per incident in the layout of the cantonal Führungsformular
    (Elementarschaden FWI BL/BS) plus empty rows for handwritten continuation
    when the digital board is unavailable.

    Raises:
        404: Event not found
        500: Generation failed
    """
    event_result = await db.execute(select(Event).where(Event.id == event_id))
    event = event_result.scalar_one_or_none()

    if not event:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=ErrorMessages.EVENT_NOT_FOUND)

    try:
        data = await collect_event_report_data(db, event_id)
        home_city = await read(db, HOME_CITY)
        station_name = await read(db, FIRESTATION_NAME)
        logo = await get_report_logo(db)
        photos = await asyncio.to_thread(_collect_report_photos, data)
        pdf_bytes = await asyncio.to_thread(build_lageblatt_pdf, data, home_city, photos, logo, station_name)

        date_str = _file_stamp("%Y-%m-%d-%H%M")
        filename = f"lageblatt-{slugify_event_name(event.name)}-{date_str}.pdf"

        return StreamingResponse(
            BytesIO(pdf_bytes),
            media_type="application/pdf",
            headers={"Content-Disposition": f'attachment; filename="{filename}"'},
        )

    except Exception as e:
        logger.error("Lageblatt generation failed for event %s: %s", event_id, e, exc_info=True)
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail=ErrorMessages.EXPORT_FAILED
        ) from e


@router.get(
    "/events/{event_id}/einsaetze.xlsx",
    response_class=StreamingResponse,
    responses=_XLSX | refusals({404: NO_EVENT, 500: "The export failed."}),
)
@limiter.limit(RateLimits.EXPORT)
async def export_event_einsaetze(
    request: Request,
    event_id: uuid.UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: CurrentEditor,
) -> StreamingResponse:
    """Generate the Einsätze workbook — one wide row per Schadenplatz.

    Everything one Schadenplatz's rapport recorded, on one line: Einsatz-Nr.,
    Adresse, Beginn/Ende/Dauer, the (possibly corrected) head count, the
    vehicles the crew ticked, the Eigentümer-/Halterdaten, the material answers,
    the Kurzbericht and who filed it.

    It matches no external format on purpose (plan 25, decision 21): somebody
    retypes this into the billing system by hand, so the sheet is optimised for
    being read while retyping. Schadenplätze **without** a rapport still get a
    row — the gaps have to be visible, there is no acceptance step by design.

    Raises:
        404: Event not found
        500: Generation failed
    """
    event_result = await db.execute(select(Event).where(Event.id == event_id))
    event = event_result.scalar_one_or_none()

    if not event:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=ErrorMessages.EVENT_NOT_FOUND)

    try:
        data = await collect_event_report_data(db, event_id)
        excel_buffer = await export_einsaetze_excel(data)

        date_str = _file_stamp("%Y-%m-%d")
        filename = f"einsaetze-{slugify_event_name(event.name)}-{date_str}.xlsx"

        return StreamingResponse(
            excel_buffer,
            media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            headers={"Content-Disposition": f'attachment; filename="{filename}"'},
        )

    except Exception as e:
        logger.error("Einsätze export failed for event %s: %s", event_id, e, exc_info=True)
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail=ErrorMessages.EXPORT_FAILED
        ) from e
