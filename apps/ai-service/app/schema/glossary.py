import re
from pathlib import Path

from app.schema.models import GlossaryTerm

_HEADING = re.compile(r"^##\s+(.+?)\s*$", re.MULTILINE)
_TABLES_LINE = re.compile(r"^Tables:\s*(.*)$", re.MULTILINE)


def parse_glossary(markdown: str, known_tables: set[str]) -> list[GlossaryTerm]:
    """Split an approved glossary into terms: one per `## Heading` section.

    An optional `Tables: a, b` line declares the tables the definition requires.
    It is explicit rather than inferred from the prose, because definitions also
    mention tables in order to rule them out ("never use payments.amount").
    Tables the role cannot see are dropped.
    """
    parts = _HEADING.split(markdown)
    terms: list[GlossaryTerm] = []
    # split() yields [preamble, heading1, body1, heading2, body2, ...]
    for heading, body in zip(parts[1::2], parts[2::2], strict=True):
        tables: list[str] = []
        missing: list[str] = []
        match = _TABLES_LINE.search(body)
        if match:
            declared = [t.strip() for t in match.group(1).split(",") if t.strip()]
            tables = [t for t in declared if t in known_tables]
            missing = [t for t in declared if t not in known_tables]
            body = body[: match.start()] + body[match.end() :]
        definition = body.strip()
        if not definition:
            continue
        terms.append(
            GlossaryTerm(
                term=heading.strip(), definition=definition, tables=tables, missing_tables=missing
            )
        )
    return terms


def load_glossary(
    knowledge_dir: Path, database_id: str, known_tables: set[str]
) -> list[GlossaryTerm]:
    path = knowledge_dir / database_id / "business_glossary.md"
    if not path.is_file():
        return []
    return parse_glossary(path.read_text(encoding="utf-8"), known_tables)
