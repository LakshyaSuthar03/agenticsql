import re
from dataclasses import dataclass
from pathlib import Path
from string import Template

_SECTION = re.compile(r"^\[(system|user)\]\s*$", re.MULTILINE)


@dataclass(frozen=True)
class PromptTemplate:
    name: str
    version: str
    system: Template
    user: Template

    def render(self, **values: object) -> tuple[str, str]:
        """Render (system, user). Raises KeyError if a placeholder is missing."""
        text = {k: str(v) for k, v in values.items()}
        return self.system.substitute(text).strip(), self.user.substitute(text).strip()


class PromptRegistry:
    """Loads version-controlled prompt files: prompts/<version>/<name>.txt.

    A file has a "[system]" section followed by a "[user]" section. Placeholders
    use $name / ${name} syntax so SQL braces need no escaping.
    """

    def __init__(self, prompts_dir: Path, version: str) -> None:
        self.version = version
        self._dir = prompts_dir / version
        if not self._dir.is_dir():
            raise FileNotFoundError(f"prompt version directory not found: {self._dir}")
        self._cache: dict[str, PromptTemplate] = {}

    def get(self, name: str) -> PromptTemplate:
        if name not in self._cache:
            raw = (self._dir / f"{name}.txt").read_text(encoding="utf-8")
            parts = _SECTION.split(raw)
            # split() yields ["", "system", body, "user", body]
            sections = dict(zip(parts[1::2], parts[2::2], strict=True))
            if set(sections) != {"system", "user"}:
                raise ValueError(f"prompt {name} must contain [system] and [user] sections")
            self._cache[name] = PromptTemplate(
                name=name,
                version=self.version,
                system=Template(sections["system"]),
                user=Template(sections["user"]),
            )
        return self._cache[name]
