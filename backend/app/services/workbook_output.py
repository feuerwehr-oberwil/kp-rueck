"""What every XLSX export of the app shares: how stored text becomes a cell, and how the file is saved.

A row of stored data is written with `append_row` (a single stored text with `cell_text`), and the
finished workbook is saved with `workbook_bytes`. Fixed text of the app (headers, notes) needs
neither.
"""

import re
from collections.abc import Iterable
from io import BytesIO

from openpyxl import Workbook
from openpyxl.worksheet.worksheet import Worksheet

# What a workbook file cannot hold: the control characters that the library refuses in a cell, and
# the two code points that have no place in the XML of the file. A line break and a tab are not
# in it.
_NOT_FOR_A_CELL = re.compile("[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]")


def cell_text(text: str) -> str:
    """`text` as a cell can hold it: without the characters that a workbook file cannot hold.

    A stored text can hold such a character (pasted from a terminal or a PDF, or written by an
    older version). The stored text stays as it is; the export writes the rest of it.
    """
    return _NOT_FOR_A_CELL.sub("", text)


def append_row(sheet: Worksheet, values: Iterable[object]) -> None:
    """Write `values` as the next row of `sheet`.

    For each row of stored data: a text goes through `cell_text`, each other value as it is.
    """
    sheet.append([cell_text(value) if isinstance(value, str) else value for value in values])


def workbook_bytes(workbook: Workbook) -> BytesIO:
    """Preserve text verbatim, including leading '=' and Excel error-like strings.

    None of our exports contains calculated cells. openpyxl otherwise infers formulas
    from user-controlled text, including public alarm and field-report inputs.
    Explicit string cells avoid changing the data with a visible apostrophe prefix.
    """
    for sheet in workbook:
        for row in sheet:
            for cell in row:
                if isinstance(cell.value, str):
                    cell.data_type = "s"
    output = BytesIO()
    workbook.save(output)
    output.seek(0)
    return output
