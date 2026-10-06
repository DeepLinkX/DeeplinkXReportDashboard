ALTER TABLE competitor_registry ADD COLUMN review_priority_score REAL;
ALTER TABLE competitor_registry ADD COLUMN review_priority_json TEXT;
CREATE INDEX competitor_registry_priority ON competitor_registry(relationship, review_priority_score DESC, package_name);

-- A failed/interrupted collector must never leave a score bound to older inputs.
CREATE TRIGGER competitor_priority_inputs_changed
AFTER UPDATE OF downloads_30d, likes, published_at, score_json, metadata_json, metrics_captured_at, metadata_captured_at ON competitor_registry
WHEN OLD.review_priority_json IS NOT NULL AND (
  NEW.downloads_30d IS NOT OLD.downloads_30d OR NEW.likes IS NOT OLD.likes OR
  NEW.published_at IS NOT OLD.published_at OR NEW.score_json IS NOT OLD.score_json OR
  NEW.metadata_json IS NOT OLD.metadata_json OR NEW.metrics_captured_at IS NOT OLD.metrics_captured_at OR
  NEW.metadata_captured_at IS NOT OLD.metadata_captured_at
)
BEGIN
  UPDATE competitor_registry SET review_priority_score=NULL, review_priority_json=NULL WHERE package_name=NEW.package_name;
END;
