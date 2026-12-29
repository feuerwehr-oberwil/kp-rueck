"""A value that does not fit the database is a refusal (422), not a server error.

The request models hold the rules of each route. This is the net under them, registered once
in `main.py` for each route: a number out of the range of its column, a text longer than its
column, a NUL character in a text, a text that is no id. The answer is a short German reason
and no detail of the database.

The texts that people write in an Einsatz never get here with a NUL character: their routes drop it
and store the rest (`storable_body.py`). Their ids, settings, station data and imports do.

Not here, on purpose: an error of a rule between rows (unique, foreign key, not null, check).
Such an error can be a defect of the code. It stays a server error, so the log shows it.
"""

import logging

import asyncpg
from fastapi import Request
from fastapi.responses import JSONResponse
from sqlalchemy.exc import DBAPIError

logger = logging.getLogger(__name__)

NUMBER_OUT_OF_RANGE = "Eine Zahl liegt ausserhalb des gültigen Bereichs."
TEXT_TOO_LONG = "Ein Text ist zu lang."
CHARACTER_NOT_STORABLE = "Ein Text enthält ein Zeichen, das nicht gespeichert werden kann."
NOT_AN_ID = "Eine ID ist ungültig."

# What the database refuses, by its SQLSTATE.
_REASON_BY_SQLSTATE = {
    "22003": NUMBER_OUT_OF_RANGE,  # numeric_value_out_of_range
    "22001": TEXT_TOO_LONG,  # string_data_right_truncation
    "22021": CHARACTER_NOT_STORABLE,  # character_not_in_repertoire: NUL in a text column
    "22P05": CHARACTER_NOT_STORABLE,  # untranslatable_character: NUL in a JSON column
}


def refusal_for(error: DBAPIError) -> str | None:
    """The reason for the client when `error` means «this value does not fit», else None."""
    # SQLAlchemy's adapter wraps the driver's error: `orig` is the adapter's, its cause the driver's.
    driver_error = error.orig.__cause__ if error.orig is not None else None
    reason = _REASON_BY_SQLSTATE.get(getattr(driver_error, "sqlstate", None) or "")
    if reason is not None or not isinstance(driver_error, asyncpg.DataError):
        return reason
    # The driver itself refused an argument before it sent the statement. Its cause says why:
    # the number is above the column's integer type, or the text has not the form of a UUID.
    # A wrong Python type (a `TypeError`) is a defect of the code and is not in this list.
    why = driver_error.__cause__
    if isinstance(why, OverflowError):
        return NUMBER_OUT_OF_RANGE
    if isinstance(why, ValueError) and str(why).startswith("invalid UUID"):
        return NOT_AN_ID
    return None


async def refuse_value(request: Request, exc: Exception) -> JSONResponse:
    """The handler for each database error: 422 for a value that does not fit, and each other
    error goes on as it came (to the handler for unhandled errors, and to the deadlock replay)."""
    reason = refusal_for(exc) if isinstance(exc, DBAPIError) else None
    if reason is None:
        raise exc
    logger.info("Refused %s %s: %s", request.method, request.url.path, reason)
    return JSONResponse(status_code=422, content={"detail": reason})
