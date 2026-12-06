from dataclasses import dataclass
from pathlib import Path


@dataclass(frozen=True)
class DatabaseKnowledge:
    schema: str
    glossary: str


class KnowledgeStore:
    """Static per-database schema description and business glossary (v0.1).

    v0.2 replaces the fixed schema text with retrieval over embedded metadata.
    """

    def __init__(self, knowledge_dir: Path) -> None:
        self._dir = knowledge_dir
        self._cache: dict[str, DatabaseKnowledge] = {}

    def get(self, database_id: str) -> DatabaseKnowledge | None:
        if database_id in self._cache:
            return self._cache[database_id]
        base = self._dir / database_id
        schema_file, glossary_file = base / "schema.md", base / "business_glossary.md"
        if not schema_file.is_file() or not glossary_file.is_file():
            return None
        knowledge = DatabaseKnowledge(
            schema=schema_file.read_text(encoding="utf-8").strip(),
            glossary=glossary_file.read_text(encoding="utf-8").strip(),
        )
        self._cache[database_id] = knowledge
        return knowledge
