CREATE TABLE managed_resources(
 id TEXT PRIMARY KEY NOT NULL,installation_id TEXT NOT NULL,run_id TEXT,attempt_id TEXT,
 adapter_id TEXT NOT NULL,adapter_version INTEGER NOT NULL CHECK(adapter_version>0),kind TEXT NOT NULL CHECK(kind IN('process','scratch','log','artifact')),creator TEXT NOT NULL,
 state TEXT NOT NULL CHECK(state IN('planned','creating','live','quiescing','eligible','deleting','deleted','protected','unknown','cleanup-failed','needs-human-review')),
 disposable_class TEXT NOT NULL CHECK(disposable_class IN('owned','protected','unknown')),protection_reason TEXT,created_at TEXT NOT NULL,last_verified_at TEXT,size_bytes INTEGER CHECK(size_bytes>=0),identity_json TEXT NOT NULL CHECK(json_valid(identity_json)),policy_version INTEGER NOT NULL CHECK(policy_version>0),
 CHECK((run_id IS NOT NULL AND attempt_id IS NOT NULL) OR (run_id IS NULL AND attempt_id IS NULL AND disposable_class='protected' AND protection_reason IS NOT NULL)),
 FOREIGN KEY(attempt_id,run_id) REFERENCES attempts(id,run_id),UNIQUE(id,installation_id,run_id,attempt_id)
) STRICT;
CREATE TABLE resource_intents(
 id TEXT PRIMARY KEY NOT NULL,resource_id TEXT NOT NULL,installation_id TEXT NOT NULL,run_id TEXT NOT NULL,attempt_id TEXT NOT NULL,
 operation TEXT NOT NULL CHECK(operation IN('create','terminate','delete')),expected_json TEXT NOT NULL CHECK(json_valid(expected_json)),requested_at TEXT NOT NULL,outcome TEXT CHECK(outcome IN('confirmed','failed','unknown')),
 FOREIGN KEY(resource_id,installation_id,run_id,attempt_id) REFERENCES managed_resources(id,installation_id,run_id,attempt_id),UNIQUE(id,resource_id,installation_id,run_id,attempt_id)
) STRICT;
CREATE TABLE lock_resources(id TEXT PRIMARY KEY NOT NULL,next_fencing_token INTEGER NOT NULL DEFAULT 1 CHECK(next_fencing_token>0)) STRICT;
CREATE TABLE resource_leases(
 id TEXT PRIMARY KEY NOT NULL,lock_id TEXT NOT NULL REFERENCES lock_resources(id),resource_id TEXT,installation_id TEXT NOT NULL,run_id TEXT NOT NULL,attempt_id TEXT NOT NULL,
 mode TEXT NOT NULL CHECK(mode IN('shared','exclusive')),supervisor_epoch TEXT NOT NULL,fencing_token INTEGER NOT NULL CHECK(fencing_token>0),acquired_at TEXT NOT NULL,expires_at TEXT NOT NULL CHECK(expires_at>acquired_at),released_at TEXT,release_reason TEXT,
 CHECK((released_at IS NULL AND release_reason IS NULL) OR (released_at IS NOT NULL AND release_reason IS NOT NULL)),FOREIGN KEY(attempt_id,run_id) REFERENCES attempts(id,run_id),
 FOREIGN KEY(resource_id,installation_id,run_id,attempt_id) REFERENCES managed_resources(id,installation_id,run_id,attempt_id),UNIQUE(lock_id,fencing_token)
) STRICT;
CREATE TABLE cleanup_actions(
 id TEXT PRIMARY KEY NOT NULL,intent_id TEXT NOT NULL,resource_id TEXT NOT NULL,installation_id TEXT NOT NULL,run_id TEXT NOT NULL,attempt_id TEXT NOT NULL,reason TEXT NOT NULL,
 identity_snapshot TEXT NOT NULL CHECK(json_valid(identity_snapshot)),before_json TEXT NOT NULL CHECK(json_valid(before_json)),after_json TEXT CHECK(after_json IS NULL OR json_valid(after_json)),outcome TEXT NOT NULL CHECK(outcome IN('complete','failed','needs-human-review')),error TEXT,at TEXT NOT NULL,
 FOREIGN KEY(intent_id,resource_id,installation_id,run_id,attempt_id) REFERENCES resource_intents(id,resource_id,installation_id,run_id,attempt_id)
) STRICT;
CREATE TABLE artifacts(
 id TEXT PRIMARY KEY NOT NULL,run_id TEXT NOT NULL,attempt_id TEXT NOT NULL,root_id TEXT NOT NULL CHECK(root_id IN('artifacts','logs')),relative_path TEXT NOT NULL,
 digest TEXT NOT NULL CHECK(length(digest)=64),size_bytes INTEGER NOT NULL CHECK(size_bytes>=0 AND size_bytes<=134217728),kind TEXT NOT NULL CHECK(kind IN('log','result')),redaction_status TEXT NOT NULL CHECK(redaction_status IN('verified','restricted','rejected')),retention_class TEXT NOT NULL CHECK(retention_class='protected'),created_at TEXT NOT NULL,
 FOREIGN KEY(attempt_id,run_id) REFERENCES attempts(id,run_id),UNIQUE(id,run_id,attempt_id),UNIQUE(root_id,relative_path)
) STRICT;
CREATE TABLE artifact_availability(
 artifact_id TEXT NOT NULL REFERENCES artifacts(id),sequence INTEGER NOT NULL CHECK(sequence>0),state TEXT NOT NULL CHECK(state IN('available','expired','missing','quarantined')),checked_at TEXT NOT NULL,reason TEXT NOT NULL,PRIMARY KEY(artifact_id,sequence)
) STRICT;
CREATE TRIGGER lease_conflict BEFORE INSERT ON resource_leases BEGIN
 SELECT CASE WHEN NEW.fencing_token<>(SELECT next_fencing_token FROM lock_resources WHERE id=NEW.lock_id) THEN RAISE(ABORT,'invalid fencing token') END;
 SELECT CASE WHEN EXISTS(SELECT 1 FROM resource_leases WHERE lock_id=NEW.lock_id AND released_at IS NULL AND (mode='exclusive' OR NEW.mode='exclusive')) THEN RAISE(ABORT,'lease conflict') END;
END;
CREATE TRIGGER lease_fence AFTER INSERT ON resource_leases BEGIN UPDATE lock_resources SET next_fencing_token=next_fencing_token+1 WHERE id=NEW.lock_id; END;
CREATE TRIGGER lease_immutable BEFORE UPDATE ON resource_leases WHEN OLD.released_at IS NOT NULL OR NEW.id<>OLD.id OR NEW.lock_id<>OLD.lock_id OR NEW.resource_id IS NOT OLD.resource_id OR NEW.installation_id<>OLD.installation_id OR NEW.run_id<>OLD.run_id OR NEW.attempt_id<>OLD.attempt_id OR NEW.mode<>OLD.mode OR NEW.supervisor_epoch<>OLD.supervisor_epoch OR NEW.fencing_token<>OLD.fencing_token OR NEW.acquired_at<>OLD.acquired_at OR NEW.expires_at<OLD.expires_at BEGIN SELECT RAISE(ABORT,'immutable lease identity'); END;
CREATE TRIGGER resource_identity BEFORE UPDATE ON managed_resources WHEN NEW.id<>OLD.id OR NEW.installation_id<>OLD.installation_id OR NEW.run_id IS NOT OLD.run_id OR NEW.attempt_id IS NOT OLD.attempt_id OR NEW.kind<>OLD.kind OR NEW.creator<>OLD.creator OR NEW.adapter_id<>OLD.adapter_id OR NEW.adapter_version<>OLD.adapter_version OR NEW.created_at<>OLD.created_at OR NEW.disposable_class<>OLD.disposable_class OR NEW.protection_reason IS NOT OLD.protection_reason OR (OLD.state NOT IN('planned','creating') AND NEW.identity_json<>OLD.identity_json) BEGIN SELECT RAISE(ABORT,'immutable resource ownership'); END;
CREATE TRIGGER intent_identity BEFORE UPDATE ON resource_intents WHEN OLD.outcome IS NOT NULL OR NEW.id<>OLD.id OR NEW.resource_id<>OLD.resource_id OR NEW.installation_id<>OLD.installation_id OR NEW.run_id<>OLD.run_id OR NEW.attempt_id<>OLD.attempt_id OR NEW.operation<>OLD.operation OR NEW.expected_json<>OLD.expected_json OR NEW.requested_at<>OLD.requested_at BEGIN SELECT RAISE(ABORT,'immutable execution intent'); END;
CREATE TRIGGER cleanup_guard BEFORE INSERT ON cleanup_actions BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM managed_resources WHERE id=NEW.resource_id AND disposable_class='owned' AND protection_reason IS NULL AND state IN('quiescing','eligible','deleting','deleted','cleanup-failed')) THEN RAISE(ABORT,'resource protected or unknown') END;
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM resource_intents WHERE id=NEW.intent_id AND operation IN('terminate','delete')) THEN RAISE(ABORT,'cleanup intent required') END;
END;
CREATE TRIGGER availability_sequence BEFORE INSERT ON artifact_availability WHEN NEW.sequence<>COALESCE((SELECT MAX(sequence)+1 FROM artifact_availability WHERE artifact_id=NEW.artifact_id),1) BEGIN SELECT RAISE(ABORT,'availability sequence gap'); END;
CREATE TRIGGER managed_resources_no_delete BEFORE DELETE ON managed_resources BEGIN SELECT RAISE(ABORT,'immutable execution history'); END;
CREATE TRIGGER resource_intents_no_delete BEFORE DELETE ON resource_intents BEGIN SELECT RAISE(ABORT,'immutable execution history'); END;
CREATE TRIGGER lock_resources_no_delete BEFORE DELETE ON lock_resources BEGIN SELECT RAISE(ABORT,'immutable execution history'); END;
CREATE TRIGGER resource_leases_no_delete BEFORE DELETE ON resource_leases BEGIN SELECT RAISE(ABORT,'immutable execution history'); END;
CREATE TRIGGER cleanup_actions_no_delete BEFORE DELETE ON cleanup_actions BEGIN SELECT RAISE(ABORT,'immutable execution history'); END;
CREATE TRIGGER cleanup_actions_no_update BEFORE UPDATE ON cleanup_actions BEGIN SELECT RAISE(ABORT,'immutable execution history'); END;
CREATE TRIGGER artifacts_no_delete BEFORE DELETE ON artifacts BEGIN SELECT RAISE(ABORT,'immutable execution history'); END;
CREATE TRIGGER artifacts_no_update BEFORE UPDATE ON artifacts BEGIN SELECT RAISE(ABORT,'immutable execution history'); END;
CREATE TRIGGER artifact_availability_no_delete BEFORE DELETE ON artifact_availability BEGIN SELECT RAISE(ABORT,'immutable execution history'); END;
CREATE TRIGGER artifact_availability_no_update BEFORE UPDATE ON artifact_availability BEGIN SELECT RAISE(ABORT,'immutable execution history'); END;
