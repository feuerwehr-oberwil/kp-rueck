"""Constrained field types shared by the create, update and import paths.

One rule per stored column, written once: a create schema, the matching update schema and
the Excel import (`services/excel_import_export.py`, which validates every row through the
create schema) all use the same type, so none of them can let through a value the database
or the response model refuses later – that used to answer 500, and for a stored row, 500
on every read after it.

The lengths are the column lengths in `models.py` (or a tighter business limit where one
already existed). Update schemas declare these as `X | None = None` and add
`reject_null` for the columns that cannot be empty: an omitted field stays omitted (the
CRUD dumps `exclude_unset`), an explicit null on a NOT NULL column is a 422.
"""

from decimal import Decimal
from typing import Annotated, Any

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, StringConstraints

# PostgreSQL INTEGER.
INT32_MAX = 2_147_483_647

# A required single-line text column: stripped, never blank, at most N characters.
RequiredText50 = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=50)]
RequiredText100 = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]

# An optional short text column (Funktion, Telefon): stripped, may be empty, capped at the column.
OptionalText50 = Annotated[str, StringConstraints(strip_whitespace=True, max_length=50)]

# A position in a sorted list (Reihenfolge): a non-negative INTEGER.
SortOrder = Annotated[int, Field(ge=0, le=INT32_MAX)]

# Limits that a validator or the column checks, with a sentence of its own. These types only
# STATE the limit in the API description: a constraint here would answer another text.
#: Latitude and longitude of an Einsatz (`incidents.py::check_coordinate`).
Latitude = Annotated[
    str | Decimal,
    Field(description="-90 to 90, as a number or as its text.", json_schema_extra={"minimum": -90, "maximum": 90}),
]
Longitude = Annotated[
    str | Decimal,
    Field(description="-180 to 180, as a number or as its text.", json_schema_extra={"minimum": -180, "maximum": 180}),
]
#: A title or a name: not blank, at most 200 characters.
StatedTitle = Annotated[str, Field(json_schema_extra={"minLength": 1, "maxLength": 200, "pattern": r"\S"})]
#: A free text (Meldung, Notizen).
StatedFreeText = Annotated[str, Field(json_schema_extra={"maxLength": 2000})]
#: The column lengths; a longer text is a 422 (`value_refusal.py`).
StatedText20 = Annotated[str, Field(json_schema_extra={"maxLength": 20})]
StatedText50 = Annotated[str, Field(json_schema_extra={"maxLength": 50})]
StatedText100 = Annotated[str, Field(json_schema_extra={"maxLength": 100})]
StatedText255 = Annotated[str, Field(json_schema_extra={"maxLength": 255})]
StatedInt32 = Annotated[int, Field(json_schema_extra={"minimum": -INT32_MAX - 1, "maximum": INT32_MAX})]


def _collapse_whitespace(value: str) -> str:
    return " ".join(value.split())


# A person's name: a required text with inner runs of whitespace collapsed to one space.
PersonName = Annotated[RequiredText100, AfterValidator(_collapse_whitespace)]


def reject_null[T](value: T | None) -> T:
    """Refuse an explicit null for a column that cannot be empty.

    For update schemas only: `_not_null = field_validator("name", ...)(reject_null)`,
    with `model_config = STATES_NOT_NULL`, so that the API description says it too.
    Validators do not run on defaults, so a field the client omitted is untouched.
    """
    if value is None:
        raise ValueError("Field cannot be null")
    return value


def _state_not_null(schema: dict[str, Any], model: type[BaseModel]) -> None:
    for validator in model.__pydantic_decorators__.field_validators.values():
        if validator.func is not reject_null:
            continue
        for name in validator.info.fields:
            field = schema["properties"][name]
            forms = [form for form in field.pop("anyOf") if form != {"type": "null"}]
            field |= forms[0] if len(forms) == 1 else {"anyOf": forms}


#: The config of an update schema that uses `reject_null`: its description leaves the null out.
STATES_NOT_NULL = ConfigDict(json_schema_extra=_state_not_null)
