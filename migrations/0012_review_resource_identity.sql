-- Recovery checks the same resource across operations. Keep mutable retry and
-- status fields out of the index so dispatch updates do not rewrite it.
CREATE INDEX review_resource_identity
  ON review_operation_resources(package_name, kind, version);
