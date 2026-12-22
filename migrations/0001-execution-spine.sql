CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY CHECK(version>0), sha256 TEXT NOT NULL CHECK(length(sha256)=64), applied_at TEXT NOT NULL) STRICT;
CREATE TABLE principals(id TEXT PRIMARY KEY NOT NULL,kind TEXT NOT NULL CHECK(kind IN('human','agent')),scopes_json TEXT NOT NULL CHECK(json_valid(scopes_json) AND json_type(scopes_json)='array'),revoked_at TEXT) STRICT;
CREATE TABLE plans(
 id TEXT PRIMARY KEY NOT NULL,plan_digest TEXT NOT NULL,context_digest TEXT NOT NULL,scope_digest TEXT NOT NULL,
 policy_version INTEGER NOT NULL CHECK(policy_version>0),risk TEXT NOT NULL CHECK(risk IN('safe-local','human-required')),
 check_id TEXT NOT NULL,check_version INTEGER NOT NULL CHECK(check_version>0),parameters_digest TEXT NOT NULL,
 definition_json TEXT NOT NULL CHECK(json_valid(definition_json)),context_json TEXT NOT NULL CHECK(json_valid(context_json)),parameters_json TEXT NOT NULL CHECK(json_valid(parameters_json)),scope_json TEXT NOT NULL CHECK(json_valid(scope_json)),
 created_at TEXT NOT NULL,expires_at TEXT NOT NULL CHECK(expires_at>created_at),
 UNIQUE(id,plan_digest,context_digest,scope_digest,risk),UNIQUE(id,plan_digest,context_digest,scope_digest),UNIQUE(id,check_id,check_version,parameters_digest)
) STRICT;
CREATE TABLE approvals(
 id TEXT PRIMARY KEY NOT NULL,principal_id TEXT NOT NULL REFERENCES principals(id),plan_id TEXT NOT NULL,plan_digest TEXT NOT NULL,context_digest TEXT NOT NULL,scope_digest TEXT NOT NULL,action TEXT NOT NULL CHECK(action='execute'),issued_at TEXT NOT NULL,expires_at TEXT NOT NULL CHECK(expires_at>issued_at),
 FOREIGN KEY(plan_id,plan_digest,context_digest,scope_digest) REFERENCES plans(id,plan_digest,context_digest,scope_digest),
 UNIQUE(id,plan_id,plan_digest,context_digest,scope_digest,action)
) STRICT;
CREATE TABLE runs(
 id TEXT PRIMARY KEY NOT NULL,plan_id TEXT NOT NULL,plan_digest TEXT NOT NULL,context_digest TEXT NOT NULL,scope_digest TEXT NOT NULL,risk TEXT NOT NULL,
 check_id TEXT NOT NULL,check_version INTEGER NOT NULL,parameters_digest TEXT NOT NULL,
 initiator_id TEXT NOT NULL REFERENCES principals(id),approval_id TEXT,action TEXT NOT NULL CHECK(action='execute'),idempotency_key TEXT NOT NULL,request_digest TEXT NOT NULL,
 status TEXT NOT NULL CHECK(status IN('queued','running','cancel-requested','passed','failed','canceled','interrupted','blocked','unknown')),
 cleanup_status TEXT NOT NULL CHECK(cleanup_status IN('pending','complete','needs-human-review','failed')),
 created_at TEXT NOT NULL,started_at TEXT,finished_at TEXT,last_sequence INTEGER NOT NULL DEFAULT 0 CHECK(last_sequence>=0),acceptance_json TEXT NOT NULL CHECK(json_valid(acceptance_json)),
 CHECK(risk='safe-local' OR approval_id IS NOT NULL),
 CHECK((status IN('queued','running','cancel-requested') AND finished_at IS NULL) OR (status IN('passed','failed','canceled','interrupted','blocked','unknown') AND finished_at IS NOT NULL)),
 FOREIGN KEY(plan_id,plan_digest,context_digest,scope_digest,risk) REFERENCES plans(id,plan_digest,context_digest,scope_digest,risk),
 FOREIGN KEY(plan_id,check_id,check_version,parameters_digest) REFERENCES plans(id,check_id,check_version,parameters_digest),
 FOREIGN KEY(approval_id,plan_id,plan_digest,context_digest,scope_digest,action) REFERENCES approvals(id,plan_id,plan_digest,context_digest,scope_digest,action),
 UNIQUE(initiator_id,idempotency_key),UNIQUE(id,plan_id,check_id,check_version,parameters_digest)
) STRICT;
CREATE TABLE attempts(
 id TEXT PRIMARY KEY NOT NULL,run_id TEXT NOT NULL,plan_id TEXT NOT NULL,step_key TEXT NOT NULL CHECK(step_key='only'),check_id TEXT NOT NULL,check_version INTEGER NOT NULL,parameters_digest TEXT NOT NULL,
 ordinal INTEGER NOT NULL CHECK(ordinal>0),status TEXT NOT NULL CHECK(status IN('running','passed','failed','canceled','interrupted','unknown')),
 started_at TEXT NOT NULL,finished_at TEXT,exit_code INTEGER,signal TEXT,outcome_kind TEXT,start_fingerprint TEXT NOT NULL,end_fingerprint TEXT,result_json TEXT CHECK(result_json IS NULL OR json_valid(result_json)),
 CHECK((status='running' AND finished_at IS NULL) OR (status<>'running' AND finished_at IS NOT NULL)),CHECK(status<>'passed' OR (exit_code IS NOT NULL AND exit_code=0)),
 FOREIGN KEY(run_id,plan_id,check_id,check_version,parameters_digest) REFERENCES runs(id,plan_id,check_id,check_version,parameters_digest),
 UNIQUE(id,run_id),UNIQUE(run_id,ordinal)
) STRICT;
CREATE TABLE run_events(
 run_id TEXT NOT NULL REFERENCES runs(id),seq INTEGER NOT NULL CHECK(seq>0),schema_version INTEGER NOT NULL CHECK(schema_version=1),attempt_id TEXT,type TEXT NOT NULL,at TEXT NOT NULL,payload_json TEXT NOT NULL CHECK(json_valid(payload_json) AND length(payload_json)<=65536),
 CHECK(type NOT LIKE 'attempt.%' OR attempt_id IS NOT NULL),FOREIGN KEY(attempt_id,run_id) REFERENCES attempts(id,run_id),PRIMARY KEY(run_id,seq)
) STRICT;
CREATE UNIQUE INDEX one_active_attempt ON attempts(run_id,step_key) WHERE status='running';
CREATE INDEX runs_by_time ON runs(created_at);
CREATE TRIGGER approval_human BEFORE INSERT ON approvals BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM principals WHERE id=NEW.principal_id AND kind='human' AND revoked_at IS NULL) THEN RAISE(ABORT,'human issuer required') END;
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM plans WHERE id=NEW.plan_id AND NEW.expires_at<=expires_at AND NEW.issued_at>=created_at) THEN RAISE(ABORT,'approval outside plan lifetime') END;
END;
CREATE TRIGGER run_principal BEFORE INSERT ON runs BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM principals WHERE id=NEW.initiator_id AND revoked_at IS NULL) THEN RAISE(ABORT,'revoked principal') END;
END;
CREATE TRIGGER event_sequence BEFORE INSERT ON run_events BEGIN
 SELECT CASE WHEN NEW.seq<>(SELECT last_sequence+1 FROM runs WHERE id=NEW.run_id) THEN RAISE(ABORT,'event sequence gap') END;
END;
CREATE TRIGGER event_highwater AFTER INSERT ON run_events BEGIN UPDATE runs SET last_sequence=NEW.seq WHERE id=NEW.run_id; END;
CREATE TRIGGER run_identity BEFORE UPDATE ON runs WHEN
 NEW.id<>OLD.id OR NEW.plan_id<>OLD.plan_id OR NEW.plan_digest<>OLD.plan_digest OR NEW.context_digest<>OLD.context_digest OR NEW.scope_digest<>OLD.scope_digest OR NEW.risk<>OLD.risk OR NEW.initiator_id<>OLD.initiator_id OR NEW.approval_id IS NOT OLD.approval_id OR NEW.action<>OLD.action OR NEW.idempotency_key<>OLD.idempotency_key OR NEW.request_digest<>OLD.request_digest OR NEW.check_id<>OLD.check_id OR NEW.check_version<>OLD.check_version OR NEW.parameters_digest<>OLD.parameters_digest OR NEW.created_at<>OLD.created_at
 BEGIN SELECT RAISE(ABORT,'immutable run identity'); END;
CREATE TRIGGER run_transition BEFORE UPDATE OF status ON runs WHEN NEW.status<>OLD.status AND NOT (
 (OLD.status='queued' AND NEW.status IN('running','cancel-requested','blocked','canceled','interrupted','unknown')) OR
 (OLD.status='running' AND NEW.status IN('cancel-requested','passed','failed','canceled','interrupted','unknown')) OR
 (OLD.status='cancel-requested' AND NEW.status IN('canceled','failed','interrupted','unknown')))
 BEGIN SELECT RAISE(ABORT,'invalid run transition'); END;
CREATE TRIGGER run_terminal BEFORE UPDATE ON runs WHEN OLD.finished_at IS NOT NULL AND (NEW.status<>OLD.status OR NEW.finished_at IS NOT OLD.finished_at OR NEW.started_at IS NOT OLD.started_at OR NEW.acceptance_json<>OLD.acceptance_json) BEGIN SELECT RAISE(ABORT,'immutable terminal outcome'); END;
CREATE TRIGGER attempt_terminal BEFORE UPDATE ON attempts WHEN OLD.finished_at IS NOT NULL BEGIN SELECT RAISE(ABORT,'immutable terminal attempt'); END;
CREATE TRIGGER attempt_identity BEFORE UPDATE ON attempts WHEN NEW.id<>OLD.id OR NEW.run_id<>OLD.run_id OR NEW.plan_id<>OLD.plan_id OR NEW.step_key<>OLD.step_key OR NEW.check_id<>OLD.check_id OR NEW.check_version<>OLD.check_version OR NEW.parameters_digest<>OLD.parameters_digest OR NEW.ordinal<>OLD.ordinal OR NEW.started_at<>OLD.started_at OR NEW.start_fingerprint<>OLD.start_fingerprint BEGIN SELECT RAISE(ABORT,'immutable attempt identity'); END;
CREATE TRIGGER schema_migrations_no_update BEFORE UPDATE ON schema_migrations BEGIN SELECT RAISE(ABORT,'immutable history'); END;
CREATE TRIGGER schema_migrations_no_delete BEFORE DELETE ON schema_migrations BEGIN SELECT RAISE(ABORT,'immutable history'); END;
CREATE TRIGGER plans_no_update BEFORE UPDATE ON plans BEGIN SELECT RAISE(ABORT,'immutable history'); END;
CREATE TRIGGER plans_no_delete BEFORE DELETE ON plans BEGIN SELECT RAISE(ABORT,'immutable history'); END;
CREATE TRIGGER approvals_no_update BEFORE UPDATE ON approvals BEGIN SELECT RAISE(ABORT,'immutable history'); END;
CREATE TRIGGER approvals_no_delete BEFORE DELETE ON approvals BEGIN SELECT RAISE(ABORT,'immutable history'); END;
CREATE TRIGGER run_events_no_update BEFORE UPDATE ON run_events BEGIN SELECT RAISE(ABORT,'immutable history'); END;
CREATE TRIGGER run_events_no_delete BEFORE DELETE ON run_events BEGIN SELECT RAISE(ABORT,'immutable history'); END;
CREATE TRIGGER runs_no_delete BEFORE DELETE ON runs BEGIN SELECT RAISE(ABORT,'immutable history'); END;
CREATE TRIGGER attempts_no_delete BEFORE DELETE ON attempts BEGIN SELECT RAISE(ABORT,'immutable history'); END;
CREATE TRIGGER principals_no_delete BEFORE DELETE ON principals BEGIN SELECT RAISE(ABORT,'immutable history'); END;
CREATE TRIGGER principal_identity BEFORE UPDATE ON principals WHEN NEW.id<>OLD.id OR NEW.kind<>OLD.kind OR NEW.scopes_json<>OLD.scopes_json OR (OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS NOT OLD.revoked_at) BEGIN SELECT RAISE(ABORT,'immutable principal identity'); END;
