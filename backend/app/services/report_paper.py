"""The look of the Einsatztagebuch: the flowables its sheets are built from.

A port of the KP Front Einsatzrapport, so both papers of one night look like sheets from one
house. The model is kp-front `backend/app/report/styles.py` (styles, the framed form box, the
table look, the page count) and the roster of its `compose.py`. Only what the Einsatztagebuch
draws is here. Colours that both papers share come from `paper_palette`.

Pure reportlab: no database access, no vocabulary.
"""

from collections.abc import Callable, Sequence
from dataclasses import dataclass
from typing import Any

from reportlab.lib import colors
from reportlab.lib.enums import TA_CENTER, TA_LEFT, TA_RIGHT
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import mm
from reportlab.pdfbase.pdfmetrics import stringWidth
from reportlab.pdfgen import canvas as _canvas
from reportlab.platypus import CondPageBreak, Flowable, HRFlowable, Image, Paragraph, Spacer, Table, TableStyle

from . import paper_palette as paper

#: The page: 14 mm on every side, and a frame without padding, so a table is as wide as the
#: rule of the heading above it.
MARGIN = 14 * mm
CONTENT_W = A4[0] - 2 * MARGIN

#: Lines and stubs that say «write here».
WRITE = colors.HexColor("#969696")
#: A time the app derived (the end of the Ereignis for somebody who never checked out).
DERIVED_INK = "#969696"
DIM_INK = "#5b6573"
_FORM_INK = colors.HexColor("#141414")
_FORM_LABEL = colors.HexColor("#3c3c3c")
_RULE = colors.HexColor("#282828")
_WRITE_DASH = (1, (0.8, 0.8))

#: A section heading moves to the next page when less than this is left under it.
_HEAD_MIN_SPACE = 38 * mm

type Styles = dict[str, ParagraphStyle]
type Cell = Flowable | str | Sequence[Flowable]


def esc(text: str | None) -> str:
    """Text for Paragraph markup."""
    return (text or "").replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def styles() -> Styles:
    """The paragraph styles of the sheet."""
    base = getSampleStyleSheet()
    ink, dim = paper.INK, paper.DIM

    def link(color: colors.Color) -> dict[str, Any]:
        """A thin underline a little below the baseline: a link is a hint, not a strike-through."""
        return {"underlineWidth": 0.4, "underlineOffset": "-0.18*F", "underlineColor": color}

    def style(name: str, **kw: Any) -> ParagraphStyle:
        return ParagraphStyle(f"etb_{name}", parent=base["Normal"], **kw)

    return {
        "title": ParagraphStyle(
            "etb_title",
            parent=base["Title"],
            fontSize=20,
            leading=24,
            textColor=ink,
            spaceAfter=2,
            alignment=TA_LEFT,
        ),
        "exercise": style(
            "exercise", fontSize=11, leading=13, textColor=paper.EXERCISE, fontName="Helvetica-Bold", spaceAfter=3
        ),
        "h2": ParagraphStyle(
            "etb_h2",
            parent=base["Heading2"],
            fontSize=12.5,
            leading=14,
            textColor=ink,
            spaceBefore=16,
            spaceAfter=2,
            alignment=TA_LEFT,
            keepWithNext=1,
        ),
        "h3": ParagraphStyle(
            "etb_h3",
            parent=base["Heading3"],
            fontSize=10.5,
            leading=13,
            textColor=ink,
            spaceBefore=6,
            spaceAfter=3,
            alignment=TA_LEFT,
        ),
        "body": style("body", fontSize=10, leading=13.5, textColor=ink, alignment=TA_LEFT, **link(ink)),
        "label": style("label", fontSize=8.5, leading=12, textColor=dim, fontName="Helvetica-Bold"),
        "sub": style(
            "sub", fontSize=9.5, leading=12, textColor=ink, fontName="Helvetica-Bold", spaceBefore=2, spaceAfter=2
        ),
        "cell": style("cell", fontSize=9, leading=12, textColor=ink, **link(ink)),
        "celldim": style("celldim", fontSize=9, leading=12, textColor=dim),
        "cellhead": style("cellhead", fontSize=8, leading=10, textColor=dim, fontName="Helvetica-Bold"),
        "muted": style("muted", fontSize=9, leading=12, textColor=dim, **link(dim)),
        "bullet": style("bullet", fontSize=9, leading=12, textColor=ink, leftIndent=8, bulletIndent=0, spaceAfter=1),
        "check": style("check", fontSize=8.5, leading=10, textColor=ink, alignment=TA_CENTER),
        "rcell": style("rcell", fontSize=8.5, leading=10, textColor=ink),
        "ramt": style("ramt", fontSize=8.5, leading=10, textColor=ink, alignment=TA_RIGHT),
        "rdash": style("rdash", fontSize=8.5, leading=10, textColor=dim, alignment=TA_CENTER),
    }


def fit_text(text: str, max_w: float, font: str = "Helvetica", size: float = 9) -> str:
    """`text`, cut to `max_w` with an ellipsis."""
    if stringWidth(text, font, size) <= max_w:
        return text
    while text and stringWidth(text + "…", font, size) > max_w:
        text = text[:-1]
    return text + "…"


class NumberedCanvas(_canvas.Canvas):  # type: ignore[misc]  # reportlab ships no stubs – Canvas is Any
    """Stamps «n / total» at the bottom right of every page and `footer_label` at the bottom
    left. Two passes: the page count is known only when the last page is drawn."""

    footer_label = ""

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        super().__init__(*args, **kwargs)
        self._saved_states: list[dict[str, Any]] = []

    def showPage(self) -> None:  # noqa: N802 (reportlab API name)
        self._saved_states.append(dict(self.__dict__))
        self._startPage()

    def save(self) -> None:
        total = len(self._saved_states)
        for state in self._saved_states:
            self.__dict__.update(state)
            width = self._pagesize[0]
            self.setFont("Helvetica", 8)
            self.setFillColor(paper.DIM)
            self.drawRightString(width - MARGIN, 8 * mm, f"{self._pageNumber} / {total}")
            if self.footer_label:
                self.drawString(MARGIN, 8 * mm, fit_text(self.footer_label, width - 2 * MARGIN - 26 * mm, size=8))
            _canvas.Canvas.showPage(self)
        _canvas.Canvas.save(self)


def numbered_canvas(footer_label: str) -> type[NumberedCanvas]:
    """The canvas class for `doc.build(canvasmaker=…)` with this footer text."""
    return type("FooterCanvas", (NumberedCanvas,), {"footer_label": footer_label})


def head(text: str, st: Styles, *, over_table: bool = False) -> list[Flowable]:
    """A section heading: bold line and the dark rule under it.

    `over_table`: the heading stands over a table that may run for pages. Glued to it, the
    whole table would move to the next page, so the heading only asks for room for its first
    rows. Otherwise heading and rule stay with what follows them.
    """
    rule = HRFlowable(width="100%", thickness=1.1, color=_RULE, spaceBefore=0, spaceAfter=7, lineCap="butt")
    if over_table:
        return [CondPageBreak(_HEAD_MIN_SPACE), Paragraph(esc(text), st["h2"]), rule]
    rule.keepWithNext = 1
    return [Paragraph(esc(text), st["h2"]), rule]


def write_lines(n: int, width: float = CONTENT_W, row_h: float = 8 * mm) -> Table:
    """`n` dotted lines for the pen."""
    heights = [row_h - 7, *[row_h] * (n - 1)]
    table = Table([[""] for _ in range(n)], colWidths=[width], rowHeights=heights)
    table.setStyle(TableStyle([("LINEBELOW", (0, 0), (-1, -1), 0.5, WRITE, *_WRITE_DASH)]))
    return table


def grid_table(header: Sequence[str], rows: Sequence[Sequence[Cell]], widths: Sequence[float], st: Styles) -> Table:
    """The one table look of the sheet: hairline grid, grey head that repeats on every page,
    9 pt cells, no stripes. A width of 0 takes what the other columns leave."""
    flex = CONTENT_W - sum(widths)
    body = [[Paragraph(esc(c), st["cell"]) if isinstance(c, str) else c for c in row] for row in rows]
    table = Table(
        [[Paragraph(esc(h), st["cellhead"]) for h in header], *body],
        colWidths=[w or flex for w in widths],
        repeatRows=1,
        # A row taller than a page (one long Notiz) runs on overleaf.
        splitInRow=1,
    )
    table.setStyle(
        TableStyle(
            [
                ("GRID", (0, 0), (-1, -1), 0.4, paper.GRID),
                ("BACKGROUND", (0, 0), (-1, 0), paper.PANEL),
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("TOPPADDING", (0, 0), (-1, -1), 4),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
                ("LEFTPADDING", (0, 0), (-1, -1), 5),
                ("RIGHTPADDING", (0, 0), (-1, -1), 5),
            ]
        )
    )
    return table


_NO_PADDING: list[tuple[Any, ...]] = [
    ("VALIGN", (0, 0), (-1, -1), "TOP"),
    ("TOPPADDING", (0, 0), (-1, -1), 0),
    ("BOTTOMPADDING", (0, 0), (-1, -1), 0),
    ("LEFTPADDING", (0, 0), (-1, -1), 0),
    ("RIGHTPADDING", (0, 0), (-1, -1), 0),
]


def letterhead(logo: Image | None, lines: Sequence[Flowable]) -> list[Flowable]:
    """The logo at the left, the title block beside it; without a logo the title block alone."""
    if logo is None:
        return [*lines, Spacer(1, 10)]
    logo_w = logo.drawWidth + 5 * mm
    table = Table([[logo, list(lines)]], colWidths=[logo_w, CONTENT_W - logo_w])
    table.setStyle(TableStyle([*_NO_PADDING, ("VALIGN", (0, 0), (-1, -1), "MIDDLE")]))
    return [table, Spacer(1, 10)]


# --------------------------------------------------------------------------- the form box

#: How far a wrapped value's next line hangs under the one above it.
_WRAP_LEAD = 4.0 * mm


#: `FormField.max_lines` for a value that must stand in full: it wraps as far as it needs.
ALL_LINES = 10_000


@dataclass(frozen=True)
class FormField:
    """One field of a form row: «Label: value», or «Label: ······» for the pen when `value`
    is empty.

    `w`: its share of the row's width. `rule`: the dotted line is drawn after a printed value
    too – a signature, or a line somebody completes by hand. `max_lines`: how far the value
    may wrap; what is longer ends in an ellipsis.
    """

    label: str
    value: str = ""
    w: float = 1.0
    rule: bool = False
    max_lines: int = 2


def _break_at(text: str, max_w: float, font: str, size: float) -> int:
    """Where to cut `text` so the first piece fits `max_w`: after the last space that fits,
    or inside a word that is too wide alone. At least 1, so a caller's loop always advances."""
    fit = 0
    for i in range(1, len(text) + 1):
        if stringWidth(text[:i], font, size) > max_w:
            break
        fit = i
    if fit >= len(text):
        return len(text)
    space = text.rfind(" ", 0, fit + 1)
    return space if space > 0 else max(1, fit)


def _wrap_value(text: str, max_w: float, max_lines: int, font: str = "Helvetica", size: float = 9) -> list[str]:
    """The lines a form value is drawn on, `max_lines` at most; a line break in it is kept.
    The last line comes back whole: the drawing cuts it with an ellipsis."""
    if "\n" not in text and stringWidth(text, font, size) <= max_w:
        return [text]
    lines: list[str] = []
    rest = text
    while rest:
        if len(lines) == max_lines - 1:
            last, more, _ = rest.partition("\n")
            lines.append(last + "…" if more else last)
            break
        cut = _break_at(rest.partition("\n")[0], max_w, font, size)
        lines.append(rest[:cut].rstrip())
        rest = rest[cut:].lstrip()
    return [line for line in lines if line] or [text]


@dataclass(frozen=True)
class _Placed:
    """A field with its place in the flowable: x, width, where its value starts, its lines."""

    field: FormField
    x: float
    w: float
    value_x: float
    lines: list[str]


class FormRows(Flowable):  # type: ignore[misc]  # reportlab ships no stubs – Flowable is Any
    """Rows of form fields with dotted lines for the pen; `boxed` draws the frame around them.

    A printed value stands on the line, as handwriting would. The values of one column start
    at the same x: the widest label at that x sets it.
    """

    def __init__(
        self, rows: Sequence[Sequence[FormField]], *, boxed: bool = False, width: float = CONTENT_W, pitch: float = 0
    ) -> None:
        super().__init__()
        self.width = width
        self.boxed = boxed
        self.pitch = pitch or 8.5 * mm
        self._pad = 3 * mm if boxed else 0.0
        # Each row's text hangs at the bottom of its slot, so the first row brings its own air:
        # a smaller pad at the top makes the two look equal.
        self._pad_top = max(0.0, self._pad - 5)
        inner = width - 2 * self._pad
        stops = self._tab_stops(rows, inner)
        # The geometry is resolved here: the height must be true before reportlab lays out.
        self._rows = [self._place(row, inner, stops) for row in rows]
        self._extra = [max((len(p.lines) for p in row), default=1) - 1 for row in self._rows]
        self.height = (
            len(self._rows) * self.pitch
            + sum(self._extra) * _WRAP_LEAD
            + self._pad
            + self._pad_top
            - (0 if boxed else 2.5 * mm)
        )

    def wrap(self, availWidth: float, availHeight: float) -> tuple[float, float]:  # noqa: N803 (reportlab API)
        return self.width, self.height

    @staticmethod
    def _tab_stops(rows: Sequence[Sequence[FormField]], inner: float) -> dict[float, float]:
        stops: dict[float, float] = {}
        for row in rows:
            x = 0.0
            for f in row:
                key = round(x, 3)
                stops[key] = max(stops.get(key, 0.0), stringWidth(f"{f.label}:", "Helvetica", 9.5))
                x += inner * f.w
        return stops

    def _place(self, row: Sequence[FormField], inner: float, stops: dict[float, float]) -> list[_Placed]:
        out: list[_Placed] = []
        offset = 0.0
        for f in row:
            x = self._pad + offset
            w = inner * f.w
            value_x = x + stops[round(offset, 3)] + 2 * mm
            # A field with a rule stays on one line: its rule starts where the value ends.
            wrappable = bool(f.value) and not f.rule
            lines = _wrap_value(f.value, w - (value_x - x) - 4 * mm, f.max_lines) if wrappable else [f.value]
            out.append(_Placed(f, x, w, value_x, lines))
            offset += w
        return out

    def draw(self) -> None:
        c = self.canv
        if self.boxed:
            c.setStrokeColor(_RULE)
            c.setLineWidth(1.1)
            c.rect(0, 0, self.width, self.height)
        drop = 0.0  # every wrapped line above pushes the rows under it down
        for i, row in enumerate(self._rows):
            y = self.height - self._pad_top - (i + 1) * self.pitch - drop + 2.4 * mm  # text baseline
            for p in row:
                c.setFont("Helvetica", 9.5)
                c.setFillColor(_FORM_LABEL)
                c.drawString(p.x, y, f"{p.field.label}:")
                room = p.w - (p.value_x - p.x) - 4 * mm
                drawn = [*p.lines[:-1], fit_text(p.lines[-1], room)] if p.field.value else []
                if not drawn or p.field.rule:
                    # The rule starts clear of what is printed: a place to write, not an underline.
                    start = p.value_x + (stringWidth(drawn[-1], "Helvetica", 9) + 2 * mm if drawn else 0)
                    c.saveState()
                    c.setStrokeColor(WRITE)
                    c.setLineWidth(0.5)
                    c.setDash(0.8, 0.8)
                    c.line(start, y - 0.6 * mm, p.x + p.w - 2 * mm, y - 0.6 * mm)
                    c.restoreState()
                c.setFont("Helvetica", 9)
                c.setFillColor(_FORM_INK)
                for n, line in enumerate(drawn):
                    c.drawString(p.value_x, y - n * _WRAP_LEAD, line)
            drop += self._extra[i] * _WRAP_LEAD


# --------------------------------------------------------------------------- the roster

#: The gutter between the two halves of the roster, and the tick box.
_GUTTER = 3 * mm
_CHECK_W = 4 * mm
#: How tall one piece of the roster may get that cannot break across pages.
_CHUNK_H = 72


@dataclass(frozen=True)
class Stint:
    """One stretch of presence as printed. An empty end is a dotted line for the pen;
    `derived`: the end is not a recorded time and prints grey."""

    von: str = ""
    bis: str = ""
    derived: bool = False


@dataclass(frozen=True)
class RosterRow:
    """One person of the roster; an empty `name` is a row for the pen."""

    name: str = ""
    stints: Sequence[Stint] = ()
    note: str = ""


def _check_box(ticked: bool, st: Styles) -> Table:
    """The tick box: 4 mm square, whatever the row around it does."""
    box = Table([[Paragraph("<b>X</b>" if ticked else "", st["check"])]], colWidths=[_CHECK_W], rowHeights=[_CHECK_W])
    box.setStyle(
        TableStyle([*_NO_PADDING, ("BOX", (0, 0), (-1, -1), 0.5, WRITE), ("VALIGN", (0, 0), (-1, -1), "MIDDLE")])
    )
    return box


def _write_rule(width: float, size: float = 8.5) -> Table:
    """A dotted line at the height of a text line, so it stands beside its tick box and not
    under it."""
    table = Table([[""]], colWidths=[width], rowHeights=[size * 1.2])
    table.setStyle(TableStyle([*_NO_PADDING, ("LINEBELOW", (0, 0), (0, 0), 0.5, WRITE, *_WRITE_DASH)]))
    table.hAlign = "LEFT"
    return table


def _two_up[T](items: Sequence[T], make_column: Callable[[Sequence[T]], Table], col_w: float) -> Table:
    """`items` in two columns that read down the left, then down the right, and still break
    across pages: the outer table has one row per chunk of `_CHUNK_H`, and reportlab splits
    between those rows."""
    half = -(-len(items) // 2)
    left, right = items[:half], items[half:]
    rows: list[list[Table | str]] = []
    i = 0
    while i < half:
        # Grow the chunk while both halves fit; at least one item, so one tall row cannot loop.
        k = 1
        while i + k <= half:
            tallest = max(
                make_column(left[i : i + k]).wrap(col_w, _CHUNK_H * 4)[1],
                make_column(right[i : i + k]).wrap(col_w, _CHUNK_H * 4)[1],
            )
            if tallest > _CHUNK_H:
                k = max(1, k - 1)
                break
            k += 1
        k = min(k, half - i)
        rows.append([make_column(left[i : i + k]), "", make_column(right[i : i + k])])
        i += k
    outer = Table(rows or [["", "", ""]], colWidths=[col_w, _GUTTER, col_w])
    outer.setStyle(TableStyle(_NO_PADDING))
    return outer


#: How many stints one roster row holds. A row cannot break across pages, so somebody with
#: more continues in a next row under the same name.
_STINTS_PER_ROW = 12


def _continued(people: Sequence[RosterRow]) -> list[RosterRow]:
    """`people` with no row over `_STINTS_PER_ROW` stints: the rest follows as rows marked «Forts.»."""
    rows: list[RosterRow] = []
    for person in people:
        rows.append(RosterRow(person.name, person.stints[:_STINTS_PER_ROW], person.note))
        for start in range(_STINTS_PER_ROW, len(person.stints), _STINTS_PER_ROW):
            rows.append(RosterRow(person.name, person.stints[start : start + _STINTS_PER_ROW], "Forts."))
    return rows


def roster_table(people: Sequence[RosterRow], st: Styles, width: float = CONTENT_W) -> Table:
    """The roster in two columns: tick box, name, from – to. A named person is ticked; each
    stint has its own line under the one printing of the name."""
    people = _continued(people)
    ends = [v for p in people for s in p.stints for v in (s.von, s.bis)]
    # The clock column holds what it must: «14:41» or «02.08. 14:41», capped.
    dash_w = 4 * mm
    end_w = min(max((stringWidth(v, "Helvetica", 8.5) for v in ends), default=0.0) + 1.5 * mm, 21 * mm)
    time_w = max(32 * mm, min(2 * end_w + dash_w, 46 * mm))
    end_w = (time_w - dash_w) / 2
    col_w = width / 2 - _GUTTER / 2
    name_w = col_w - _CHECK_W - time_w

    def clocks(person: RosterRow) -> Table:
        stints = person.stints or [Stint()]
        table = Table(
            [
                [
                    Paragraph(esc(s.von), st["ramt"]),
                    Paragraph(f'<font color="{DERIVED_INK}">–</font>', st["rdash"]),
                    Paragraph(
                        f'<font color="{DERIVED_INK}">{esc(s.bis)}</font>' if s.derived else esc(s.bis), st["rcell"]
                    ),
                ]
                for s in stints
            ],
            colWidths=[end_w, dash_w, end_w],
        )
        pen = [
            ("LINEBELOW", (col, r), (col, r), 0.5, WRITE, *_WRITE_DASH)
            for r, s in enumerate(stints)
            for col, v in ((0, s.von), (2, s.bis))
            if not v
        ]
        table.setStyle(TableStyle([*_NO_PADDING, ("TOPPADDING", (0, 1), (-1, -1), 2), *pen]))
        return table

    def cells(person: RosterRow) -> list[Cell]:
        if not person.name:
            return [_check_box(False, st), _write_rule(name_w - 5), ""]
        label = esc(person.name)
        if person.note:
            label += f'<font size="6.5" color="{DIM_INK}"> · {esc(person.note)}</font>'
        return [_check_box(True, st), Paragraph(label, st["rcell"]), clocks(person)]

    def column(part: Sequence[RosterRow]) -> Table:
        table = Table([cells(p) for p in part] or [["", "", ""]], colWidths=[_CHECK_W, name_w, time_w])
        table.setStyle(
            TableStyle(
                [
                    ("VALIGN", (0, 0), (-1, -1), "TOP"),
                    ("TOPPADDING", (0, 0), (-1, -1), 2.8),
                    ("BOTTOMPADDING", (0, 0), (-1, -1), 2.8),
                    ("LEFTPADDING", (0, 0), (-1, -1), 1),
                    ("LEFTPADDING", (1, 0), (1, -1), 5),
                    ("LEFTPADDING", (0, 0), (0, -1), 0),
                    ("RIGHTPADDING", (0, 0), (-1, -1), 0),
                ]
            )
        )
        return table

    return _two_up(people, column, col_w)
