-- New artifact hostname stubs are random lowercase letters and digits (eight
-- today, room to grow to the 62 a DNS label leaves beside the region suffix)
-- rather than four generated words. Stubs already reserved keep their
-- four-word shape: they are permanent origins, so the check admits both.
-- SQLite cannot alter a CHECK in place, so the table is rebuilt as in 0003.
PRAGMA defer_foreign_keys = ON;

CREATE TABLE "_stub_copy_artifact_hostname_routes" AS SELECT * FROM "artifact_hostname_routes";

DROP TRIGGER "artifact_hostname_routes_no_delete";

DROP TRIGGER "artifact_hostname_routes_identity_immutable";

DELETE FROM "artifact_hostname_routes";

DROP TABLE "artifact_hostname_routes";

CREATE TABLE artifact_hostname_routes (
  hostname_stub TEXT NOT NULL,
  region TEXT NOT NULL,
  artifact_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (region, hostname_stub),
  UNIQUE (region, artifact_id),
  CHECK (
    (
      length(hostname_stub) BETWEEN 8 AND 62
      AND hostname_stub NOT GLOB '*[^a-z0-9]*'
    )
    OR (
      hostname_stub NOT GLOB '*[^a-z-]*'
      AND hostname_stub NOT GLOB '-*'
      AND hostname_stub NOT GLOB '*-'
      AND hostname_stub NOT GLOB '*--*'
      AND length(hostname_stub) - length(replace(hostname_stub, '-', '')) = 3
    )
  )
) STRICT;

INSERT INTO "artifact_hostname_routes" SELECT * FROM "_stub_copy_artifact_hostname_routes";

DROP TABLE "_stub_copy_artifact_hostname_routes";

CREATE TRIGGER artifact_hostname_routes_no_delete
BEFORE DELETE ON artifact_hostname_routes
BEGIN
  SELECT RAISE(ABORT, 'artifact hostnames are permanent tombstones');
END;

CREATE TRIGGER artifact_hostname_routes_identity_immutable
BEFORE UPDATE OF hostname_stub, region, artifact_id
ON artifact_hostname_routes
BEGIN
  SELECT RAISE(ABORT, 'artifact hostname identities are immutable');
END;

PRAGMA defer_foreign_keys = OFF;
