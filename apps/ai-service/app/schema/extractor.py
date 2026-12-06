"""Extracts schema metadata through the read-only connection.

Tables and columns come from information_schema. Keys, CHECK constraints and
comments come from pg_catalog: information_schema.table_constraints and
referential_constraints only list constraints on tables the current role can
*write*, so they are empty for a SELECT-only role. Only objects the role can
SELECT are returned, so the index never describes tables queries cannot use.
"""

import re
from typing import Any

import psycopg

from app.schema.models import ColumnInfo, ForeignKey, TableInfo

_TABLES = """
SELECT t.table_name,
       obj_description(format('%I.%I', t.table_schema, t.table_name)::regclass, 'pg_class')
FROM information_schema.tables t
WHERE t.table_schema = 'public'
  AND t.table_type IN ('BASE TABLE', 'VIEW')
  AND has_table_privilege(format('%I.%I', t.table_schema, t.table_name), 'SELECT')
ORDER BY t.table_name
"""

_COLUMNS = """
SELECT c.table_name, c.column_name, c.data_type, c.is_nullable = 'YES',
       col_description(format('%I.%I', c.table_schema, c.table_name)::regclass, c.ordinal_position)
FROM information_schema.columns c
WHERE c.table_schema = 'public'
ORDER BY c.table_name, c.ordinal_position
"""

_CONSTRAINTS = """
SELECT con.contype,
       cl.relname,
       array_agg(att.attname ORDER BY k.ord),
       fcl.relname,
       array_agg(fatt.attname ORDER BY k.ord),
       pg_get_constraintdef(con.oid)
FROM pg_constraint con
JOIN pg_class cl ON cl.oid = con.conrelid
JOIN pg_namespace n ON n.oid = cl.relnamespace
CROSS JOIN LATERAL unnest(con.conkey) WITH ORDINALITY AS k(attnum, ord)
JOIN pg_attribute att ON att.attrelid = con.conrelid AND att.attnum = k.attnum
LEFT JOIN pg_class fcl ON fcl.oid = con.confrelid
LEFT JOIN pg_attribute fatt ON fatt.attrelid = con.confrelid AND fatt.attnum = con.confkey[k.ord]
WHERE n.nspname = 'public'
  AND con.contype IN ('p', 'f', 'c')
  AND has_table_privilege(cl.oid, 'SELECT')
  AND (con.confrelid = 0 OR has_table_privilege(con.confrelid, 'SELECT'))
GROUP BY con.oid, con.contype, cl.relname, fcl.relname
ORDER BY cl.relname, con.contype
"""

_LITERAL = re.compile(r"'((?:[^']|'')*)'::")


def parse_allowed_values(constraint_def: str) -> list[str]:
    """Pull the literal list out of `CHECK ((col = ANY (ARRAY['a'::text, ...])))`."""
    if "= ANY" not in constraint_def and " IN " not in constraint_def.upper():
        return []
    return [v.replace("''", "'") for v in _LITERAL.findall(constraint_def)]


def extract_schema(conn: psycopg.Connection[Any]) -> tuple[list[TableInfo], list[ForeignKey]]:
    tables: dict[str, TableInfo] = {
        name: TableInfo(name=name, description=desc, columns=[])
        for name, desc in conn.execute(_TABLES).fetchall()
    }
    for table, column, data_type, nullable, desc in conn.execute(_COLUMNS).fetchall():
        if table in tables:
            tables[table].columns.append(
                ColumnInfo(name=column, data_type=data_type, nullable=nullable, description=desc)
            )

    foreign_keys: list[ForeignKey] = []
    for contype, table, cols, ref_table, ref_cols, definition in conn.execute(
        _CONSTRAINTS
    ).fetchall():
        info = tables.get(table)
        if info is None:
            continue
        by_name = {c.name: c for c in info.columns}
        if contype == "p":
            for col in cols:
                if col in by_name:
                    by_name[col].is_primary_key = True
        elif contype == "f" and len(cols) == 1 and ref_table in tables:
            # Composite foreign keys are rare in analytics schemas; skipped for now.
            fk = ForeignKey(
                table=table, column=cols[0], ref_table=ref_table, ref_column=ref_cols[0]
            )
            foreign_keys.append(fk)
            if cols[0] in by_name:
                by_name[cols[0]].references = f"{ref_table}.{ref_cols[0]}"
        elif contype == "c" and len(cols) == 1 and cols[0] in by_name:
            values = parse_allowed_values(definition)
            if values:
                by_name[cols[0]].allowed_values = values

    return list(tables.values()), foreign_keys
