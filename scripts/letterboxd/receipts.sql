-- Add only after confirming the original letterboxd_import_keys ledger is intact.
-- Never reconstruct that ledger from the current PDS (removed records are absent).
CREATE TABLE IF NOT EXISTS letterboxd_import_receipts (
    did TEXT NOT NULL,
    rkey TEXT NOT NULL,
    collection TEXT NOT NULL,
    pendingHead TEXT,
    cid TEXT,
    CHECK ((cid IS NULL) != (pendingHead IS NULL)),
    PRIMARY KEY (did, rkey)
) WITHOUT ROWID;
