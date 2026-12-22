"""No column set is indexed twice.

`index=True` on a column next to a named single-column Index in `__table_args__` gave ten
columns two identical btree indexes, and every write kept both up to date (dropped in
alembic 4c2c7d2fdf54). A unique index and a plain one over the same columns count too: the
unique one already serves every lookup. Two indexes that differ in their condition, method,
operator classes or included columns are not twins.
"""

from collections import defaultdict

from app import models  # noqa: F401 – registers every model on Base.metadata
from app.database import Base


def test_no_two_indexes_cover_the_same_columns():
    twins: dict[str, list[str]] = {}
    for table in Base.metadata.sorted_tables:
        by_definition: defaultdict[tuple[str, ...], list[str]] = defaultdict(list)
        for index in table.indexes:
            options = index.dialect_options["postgresql"]
            definition = (
                *(str(e) for e in index.expressions),
                *(str(options[name]) for name in ("where", "using", "ops", "include")),
            )
            by_definition[definition].append(str(index.name))
        for definition, names in by_definition.items():
            if len(names) > 1:
                twins[f"{table.name}: {definition[0]}"] = sorted(names)
    assert twins == {}
