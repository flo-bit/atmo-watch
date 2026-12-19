-- Add only after confirming the original letterboxd_import_keys ledger is intact.
-- Never reconstruct that ledger from the current PDS (removed records are absent).
CREATE TABLE IF NOT EXISTS letterboxd_import_receipts (
    did TEXT NOT NULL,
    rkey TEXT NOT NULL,
    collection TEXT NOT NULL,
    source TEXT,
    pendingId TEXT,
    pendingHead TEXT,
    cid TEXT,
    CHECK ((cid IS NULL) != (pendingHead IS NULL)),
    PRIMARY KEY (did, rkey)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS letterboxd_sources ON letterboxd_import_receipts (did, source);
CREATE INDEX IF NOT EXISTS letterboxd_pending ON letterboxd_import_receipts (did, pendingId);
