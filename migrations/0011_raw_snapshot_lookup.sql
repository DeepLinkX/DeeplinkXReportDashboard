-- Keep search pages and competitor captures out of the snapshot resume index.
CREATE INDEX raw_snapshot_lookup ON raw_http_bodies(run_id, purpose, captured_at DESC)
WHERE status_code BETWEEN 200 AND 299
  AND purpose IN ('package-metadata','score-metadata','package-page','score-page');
