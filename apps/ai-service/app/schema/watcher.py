"""Automatic schema re-sync on DDL.

Each analytics database has event triggers (installed by db/src/provision.ts) that
`NOTIFY qp_schema_changed` when its public schema changes. This watcher LISTENs on
one dedicated read-only connection per database and, once a burst of
notifications has been quiet for `debounce_s`, re-syncs every tenant that has an
index for that database. Sync is fingerprint-based, so DDL that does not affect the
indexed metadata (e.g. CREATE INDEX) costs only a catalog read.

Notifications sent while nobody is listening are lost, so the watcher also runs a
reconciliation sync when it (re)connects: on startup, after a database restart,
and after a deployment that changed the glossary file.
"""

import threading
import time
from collections.abc import Callable
from typing import Protocol
from uuid import UUID

import psycopg
import structlog

from app.schema.store import SyncTrigger

log = structlog.get_logger(__name__)

CHANNEL = "qp_schema_changed"


class Syncer(Protocol):
    def sync(
        self, tenant_id: UUID, database_id: str, *, force: bool = False, trigger: SyncTrigger = ...
    ) -> object: ...


class SchemaChangeWatcher:
    def __init__(
        self,
        *,
        database_urls: dict[str, str],
        tenants_for: Callable[[str], list[UUID]],
        sync: Syncer,
        debounce_s: float = 2.0,
        poll_s: float = 0.5,
    ) -> None:
        self._urls = database_urls
        self._tenants_for = tenants_for
        self._sync = sync
        self._debounce_s = debounce_s
        self._poll_s = poll_s
        self._stop = threading.Event()
        self._threads: list[threading.Thread] = []
        # Lets tests (and health checks) know a listener is connected.
        self.listening: dict[str, threading.Event] = {db: threading.Event() for db in database_urls}

    def start(self) -> None:
        for database_id, url in self._urls.items():
            thread = threading.Thread(
                target=self._run,
                args=(database_id, url),
                name=f"schema-watch-{database_id}",
                daemon=True,
            )
            thread.start()
            self._threads.append(thread)

    def stop(self, timeout: float = 5.0) -> None:
        self._stop.set()
        for thread in self._threads:
            thread.join(timeout)

    def _run(self, database_id: str, url: str) -> None:
        backoff = 1.0
        while not self._stop.is_set():
            try:
                with psycopg.connect(url, autocommit=True) as conn:
                    conn.execute(f"LISTEN {CHANNEL}")
                    self.listening[database_id].set()
                    log.info("schema_watch.listening", database_id=database_id)
                    # Catch up on anything changed while we were not listening.
                    self._resync(database_id, "reconcile", changes=None)
                    backoff = 1.0
                    self._listen(conn, database_id)
            except Exception as exc:
                self.listening[database_id].clear()
                if self._stop.is_set():
                    return
                log.warning(
                    "schema_watch.disconnected",
                    database_id=database_id,
                    error=type(exc).__name__,
                    retry_in_s=backoff,
                )
                self._stop.wait(backoff)
                backoff = min(backoff * 2, 30.0)

    def _listen(self, conn: psycopg.Connection[object], database_id: str) -> None:
        pending: list[str] = []
        last_event = 0.0
        while not self._stop.is_set():
            for notify in conn.notifies(timeout=self._poll_s):
                pending.append(notify.payload)
                last_event = time.monotonic()
            # Debounce: a migration is a burst of statements; sync once it settles.
            if pending and time.monotonic() - last_event >= self._debounce_s:
                changes, pending = pending, []
                self._resync(database_id, "ddl_event", changes=changes)

    def _resync(self, database_id: str, trigger: SyncTrigger, changes: list[str] | None) -> None:
        try:
            tenants = self._tenants_for(database_id)
        except Exception as exc:
            log.error("schema_watch.tenant_lookup_failed", error=type(exc).__name__)
            return
        if changes is not None:
            log.info(
                "schema_watch.change_detected",
                database_id=database_id,
                changes=changes[:20],
                tenants=len(tenants),
            )
        for tenant_id in tenants:
            try:
                self._sync.sync(tenant_id, database_id, trigger=trigger)
            except Exception as exc:  # keep watching; the next event or sync retries
                log.error(
                    "schema_watch.sync_failed",
                    database_id=database_id,
                    error=type(exc).__name__,
                    detail=str(exc)[:200],
                )
