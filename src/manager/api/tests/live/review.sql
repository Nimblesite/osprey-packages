-- [PACKAGE-SECURITY-SCAN-APPROVAL] Run on the disposable migrated DB as its owner.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path = registry, pg_catalog;
-- Deliberately excessive DML grants prove the row boundary independently.
GRANT INSERT, UPDATE, DELETE, SELECT ON review_submissions, review_scans, release_approvals, release_reviewers TO registry_session_runtime;
INSERT INTO principals VALUES (md5('alice')::uuid,'human','active',1,now());
INSERT INTO auth_bindings (id,principal_id,issuer,provider,provider_subject,auth_subject,state,verified_at) VALUES (md5('binding')::uuid,md5('alice')::uuid,'issuer','github','123',md5('subject')::uuid,'active',now());
INSERT INTO browser_sessions (id,cookie_digest,binding_id,principal_id,credential_epoch,token_envelope,started_at,last_used_at)
VALUES (md5('session')::uuid,'sha256:'||repeat('c',64),md5('binding')::uuid,md5('alice')::uuid,1,'sealed',now(),now());
INSERT INTO organizations (id,handle,display_name,state,governance_epoch,created_at) VALUES (md5('org')::uuid,'team','Team','active',1,now());
INSERT INTO memberships VALUES (md5('member')::uuid,md5('org')::uuid,md5('alice')::uuid,'member','human','active',1,now());
INSERT INTO packages VALUES (md5('pkg')::uuid,md5('org')::uuid,'one',md5('member')::uuid,'active','human',1,'active',now());
CREATE FUNCTION pg_temp.approve(version int) RETURNS void LANGUAGE sql AS $$
  INSERT INTO registry.release_approvals VALUES
  (md5(version::text)::uuid,md5('pkg')::uuid,1,version,'sha256:'||repeat(version::text,64),md5('alice')::uuid,statement_timestamp())
$$;
CREATE FUNCTION pg_temp.require_denied(command text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE command;
  RAISE EXCEPTION 'expected RLS denial for %', command;
EXCEPTION WHEN insufficient_privilege THEN NULL;
END $$;
-- The public identity survives broad DML grants and future governance endpoints.
DO $$ BEGIN
  BEGIN
    UPDATE organizations SET handle='renamed';
    RAISE EXCEPTION 'organization rename succeeded';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'organization identity is immutable' THEN RAISE; END IF;
  END;
  BEGIN
    UPDATE packages SET name='renamed';
    RAISE EXCEPTION 'package rename succeeded';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'package identity is immutable' THEN RAISE; END IF;
  END;
END $$;
INSERT INTO publisher_credentials VALUES (md5('alice-key')::uuid,md5('alice')::uuid,'YWxpY2Uta2V5LWZpeHR1cmU','MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE'||repeat('A',86),now(),NULL);
-- [PACKAGE-HOSTED-PUBLISH-CI] Existing workflow grants require a live scope check too.
SAVEPOINT workflow_scope;
DO $$
DECLARE org uuid; pkg uuid; wf uuid; handle text;
BEGIN
  FOREACH handle IN ARRAY ARRAY['osprey','other-team'] LOOP
    org := registry.found_organization(md5('alice')::uuid,handle,handle);
    pkg := registry.found_package(md5('alice')::uuid,org,'library');
    wf := gen_random_uuid();
    INSERT INTO registry.principals VALUES (wf,'workflow','active',1,now());
    INSERT INTO registry.package_repositories(package_id,repository_id,branch,subdirectory,bound_by,bound_at)
      VALUES(pkg,42,'main','library',md5('alice')::uuid,now());
    INSERT INTO registry.workflow_publishers VALUES(gen_random_uuid(),pkg,wf,'workflow',42,'example/library',
      '.github/workflows/release.yml','refs/heads/main',NULL,md5('alice')::uuid,md5('alice-key')::uuid,
      repeat('A',50),md5(gen_random_uuid()::text),md5(gen_random_uuid()::text),now(),now()+interval '1 day',NULL);
    -- @osprey workflow intents are held for a cosignature instead [PACKAGE-HOSTED-PUBLISH-CI-COSIGN] (cosign.sql).
    IF NOT registry.can_submit_version(wf,pkg) OR NOT registry.can_submit_version(md5('alice')::uuid,pkg) THEN
      RAISE EXCEPTION 'incorrect workflow or human publication authority for %',handle;
    END IF;
  END LOOP;
END $$;
ROLLBACK TO workflow_scope;
\ir workflow_versions.sql
\ir quarantine_clear.sql
INSERT INTO package_repositories(package_id,repository_id,branch,subdirectory,bound_by,bound_at)
VALUES(md5('pkg')::uuid,42,'main','',md5('alice')::uuid,now()-interval '1 day');
-- #129: no role, the owner included, moves a package's source without a new check and a full 24-hour quarantine.
CREATE FUNCTION pg_temp.require_rebind_refused(change text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE 'UPDATE package_repositories SET ' || change || ' WHERE package_id=md5(''pkg'')::uuid';
  RAISE EXCEPTION 'a rebind without quarantine succeeded: %',change;
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'a rebind needs a new binding check and a 24-hour quarantine' THEN RAISE; END IF;
END $$;
SELECT pg_temp.require_rebind_refused(change) FROM (VALUES
  ('repository_id=43'),('branch=''release'''),('subdirectory=''moved'''),
  ('repository_id=43,bound_at=statement_timestamp(),quarantine_until=statement_timestamp()+interval ''24 hours'''),
  ('subdirectory=''moved'',bound_at=statement_timestamp(),quarantine_until=statement_timestamp()+interval ''23 hours'',binding_check_id=gen_random_uuid()'),
  ('branch=''release'',bound_at=now()-interval ''1 hour'',quarantine_until=statement_timestamp()+interval ''24 hours'',binding_check_id=gen_random_uuid()')
) moves(change);
-- #130: a workflow grant whose passkey assertion was copied from another grant is refused, the owner's insert included.
SAVEPOINT copied_grant_assertion;
DO $$
DECLARE wf uuid := gen_random_uuid(); copy text := md5('copied-signature'); seen text;
BEGIN
  INSERT INTO registry.principals VALUES (wf,'workflow','active',1,now());
  INSERT INTO registry.workflow_publishers VALUES(gen_random_uuid(),md5('pkg')::uuid,wf,'workflow',42,'example/library',
    '.github/workflows/release.yml','refs/heads/main',NULL,md5('alice')::uuid,md5('alice-key')::uuid,
    repeat('A',50),md5('first-client-data'),copy,now()-interval '1 hour',now()+interval '1 day',NULL);
  FOREACH seen IN ARRAY ARRAY['signature','client data'] LOOP
    BEGIN
      INSERT INTO registry.workflow_publishers VALUES(gen_random_uuid(),md5('pkg')::uuid,wf,'workflow',42,'example/library',
        '.github/workflows/other.yml','refs/heads/main',NULL,md5('alice')::uuid,md5('alice-key')::uuid,repeat('A',50),
        CASE WHEN seen='signature' THEN md5('second-client-data') ELSE md5('first-client-data') END,
        CASE WHEN seen='signature' THEN copy ELSE md5('second-signature') END,now(),now()+interval '1 day',NULL);
      RAISE EXCEPTION 'a grant reusing another grant''s % was stored',seen;
    EXCEPTION WHEN raise_exception THEN
      IF SQLERRM <> 'a workflow grant''s passkey assertion must be its own' THEN RAISE; END IF;
    END;
  END LOOP;
  -- Traversal/normalization paths and malformed refs are refused by DB check constraints, owner included.
  FOR seen IN SELECT v FROM (VALUES
    ('.github/workflows/../evil.yml|refs/heads/main'),
    ('.github/workflows/a//b.yml|refs/heads/main'),
    ('.github/workflows/good.yml|refs/heads/a..b'),
    ('.github/workflows/good.yml|refs/heads/a b')
  ) t(v) LOOP
    BEGIN
      INSERT INTO registry.workflow_publishers VALUES(gen_random_uuid(),md5('pkg')::uuid,wf,'workflow',42,'example/library',
        split_part(seen,'|',1),split_part(seen,'|',2),NULL,md5('alice')::uuid,md5('alice-key')::uuid,repeat('A',50),
        md5(gen_random_uuid()::text),md5(gen_random_uuid()::text),now(),now()+interval '1 day',NULL);
      RAISE EXCEPTION 'malformed workflow grant % was stored',seen;
    EXCEPTION WHEN check_violation THEN NULL;
    END;
  END LOOP;
END $$;
ROLLBACK TO copied_grant_assertion;
RELEASE SAVEPOINT copied_grant_assertion;
INSERT INTO release_intents(id,package_id,publisher_id,repository_id,commit_sha,epoch,ordinal,requested_at,authorized_at,credential_id,authenticator_data,client_data_json,signature) SELECT md5(n::text)::uuid,md5('pkg')::uuid,md5('alice')::uuid,42,repeat('a',40),1,n,now(),now(),md5('alice-key')::uuid,repeat('A',50),repeat('A',20),repeat('A',8) FROM generate_series(1,3) n;
SET LOCAL SESSION AUTHORIZATION registry_publication_collector;
SELECT pg_temp.require_denied('SELECT registry.submit_frozen_version(md5(''1'')::uuid,md5(''pkg'')::uuid,1,1,''sha256:''||repeat(''1'',64),md5(''alice'')::uuid,''MIT'',''Test package'',''[]'',''[]'')');
RESET SESSION AUTHORIZATION;
INSERT INTO package_permissions VALUES (md5('grant')::uuid,md5('org')::uuid,md5('pkg')::uuid,md5('member')::uuid,
'publish-release','active',md5('member')::uuid,1,1,now(),NULL);
SET LOCAL SESSION AUTHORIZATION registry_publication_collector;
SELECT pg_temp.require_denied('SELECT registry.submit_frozen_version(md5(''1'')::uuid,md5(''pkg'')::uuid,2,1,''sha256:''||repeat(''1'',64),md5(''alice'')::uuid,''MIT'',''Test package'',''[]'',''[]'')');
SELECT pg_temp.require_denied('SELECT registry.submit_frozen_version(md5(''1'')::uuid,md5(''pkg'')::uuid,1,1,''sha256:''||repeat(''1'',64),md5(''alice'')::uuid,''MIT'',''Test package'',''[]'',''[]'')');
SELECT registry.remember_publication_source(md5(n::text)::uuid,98,88) FROM generate_series(1,3) n;
DO $$ BEGIN
  IF registry.remember_publication_source(md5('1')::uuid,98,88) IS DISTINCT FROM md5('1')::uuid
     OR registry.remember_publication_source(md5('1')::uuid,99,88) IS NOT NULL
     OR registry.remember_publication_source(md5('1')::uuid,98,89) IS NOT NULL THEN
    RAISE EXCEPTION 'the collector changed the original source authority'; END IF;
END $$;
SELECT registry.submit_frozen_version(md5(n::text)::uuid,md5('pkg')::uuid,1,n,'sha256:'||repeat(n::text,64),md5('alice')::uuid,'MIT','Test package','[]','[]') FROM generate_series(1,3) n;
-- Dispatch is a delivery receipt only. A lost response may repeat the same acknowledgement.
SAVEPOINT dispatch_receipt;
DO $$ DECLARE first_id uuid; BEGIN
  first_id := registry.pending_scan_dispatch();
  IF first_id IS NULL THEN RAISE EXCEPTION 'missing frozen dispatch'; END IF;
  PERFORM registry.acknowledge_scan_dispatch(first_id),registry.acknowledge_scan_dispatch(first_id);
  IF (SELECT count(*) FROM registry.scan_dispatches) <> 1 OR registry.pending_scan_dispatch() IS NOT DISTINCT FROM first_id
    THEN RAISE EXCEPTION 'incorrect acknowledgement replay'; END IF;
END $$;
RESET SESSION AUTHORIZATION;
UPDATE package_permissions SET state='revoked' WHERE id=md5('grant')::uuid;
SET LOCAL SESSION AUTHORIZATION registry_publication_collector;
SELECT pg_temp.require_denied('INSERT INTO registry.scan_dispatches VALUES (md5(''2'')::uuid) ON CONFLICT DO NOTHING');
RESET SESSION AUTHORIZATION;
GRANT SELECT,INSERT,UPDATE,DELETE ON registry.scan_dispatches TO registry_session_runtime,registry_scan_worker;
SET LOCAL SESSION AUTHORIZATION registry_session_runtime;
SELECT pg_temp.require_denied('INSERT INTO registry.scan_dispatches VALUES (md5(''3'')::uuid)');
SET LOCAL SESSION AUTHORIZATION registry_scan_worker;
SELECT pg_temp.require_denied('INSERT INTO registry.scan_dispatches VALUES (md5(''3'')::uuid)');
ROLLBACK TO dispatch_receipt;
RELEASE SAVEPOINT dispatch_receipt;
-- Retrying the exact frozen job after a lost response must enqueue it once.
SELECT registry.submit_frozen_version(md5('1')::uuid,md5('pkg')::uuid,1,1,'sha256:'||repeat('1',64),md5('alice')::uuid,'MIT','Test package','[]','[]');
DO $$ BEGIN
  BEGIN
    PERFORM registry.submit_frozen_version(md5('1')::uuid,md5('pkg')::uuid,1,1,'sha256:'||repeat('1',64),md5('alice')::uuid,'MIT','Changed','[]','[]');
    RAISE EXCEPTION 'frozen job acknowledged different discovery metadata';
  EXCEPTION WHEN unique_violation THEN NULL; END;
  BEGIN
    PERFORM registry.submit_frozen_version(md5('1')::uuid,md5('pkg')::uuid,1,1,'sha256:'||repeat('9',64),md5('alice')::uuid,'MIT','Test package','[]','[]');
    RAISE EXCEPTION 'retry silently changed the frozen source';
  EXCEPTION WHEN unique_violation THEN NULL; END;
  BEGIN
    PERFORM registry.submit_frozen_version(md5('4')::uuid,md5('pkg')::uuid,1,1,'sha256:'||repeat('1',64),md5('alice')::uuid,'MIT','Test package','[]','[]');
    RAISE EXCEPTION 'unrequested job acquired an immutable version';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
DO $$ BEGIN
  IF (SELECT count(*) FROM review_submissions) <> 1 OR NOT EXISTS (SELECT FROM review_submissions WHERE id=md5('1')::uuid)
    THEN RAISE EXCEPTION 'collector read outside its current admission scope'; END IF;
END $$;
RESET SESSION AUTHORIZATION;
UPDATE package_permissions SET state='revoked' WHERE id=md5('grant')::uuid;
SET LOCAL SESSION AUTHORIZATION registry_publication_collector;
SELECT pg_temp.require_denied('SELECT registry.submit_frozen_version(md5(''1'')::uuid,md5(''pkg'')::uuid,1,1,''sha256:''||repeat(''1'',64),md5(''alice'')::uuid,''MIT'',''Test package'',''[]'',''[]'')');
RESET SESSION AUTHORIZATION;
UPDATE package_permissions SET state='active' WHERE id=md5('grant')::uuid;
SET LOCAL SESSION AUTHORIZATION registry_scan_worker;
DO $$ BEGIN
  IF (SELECT count(*) FROM review_submissions j JOIN packages p ON p.id=j.package_id JOIN organizations o ON o.id=p.organization_id) <> 3

  THEN RAISE EXCEPTION 'worker job or identity boundary'; END IF;
END $$;
SELECT pg_temp.require_denied('SELECT principal_id FROM release_reviewers'), pg_temp.require_denied('SELECT principal_id FROM browser_sessions');
-- A previously failed low ordinal cannot monopolize an unkeyed worker.
SAVEPOINT queue_order;
RESET SESSION AUTHORIZATION;
INSERT INTO scan_claims VALUES
  (md5('1')::uuid,gen_random_uuid(),statement_timestamp()-interval '1 minute'),
  (md5('2')::uuid,gen_random_uuid(),statement_timestamp()-interval '2 minutes');
SET LOCAL SESSION AUTHORIZATION registry_scan_worker;
DO $$ BEGIN
  BEGIN
    UPDATE scan_claims SET expires_at=statement_timestamp()+interval '5 minutes' WHERE submission_id=md5('1')::uuid;
    RAISE EXCEPTION 'expired scan ticket was renewed without rotating it';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'scan retry must retain submission and rotate ticket' THEN RAISE; END IF;
  END;
  BEGIN
    UPDATE scan_claims SET submission_id=md5('3')::uuid,ticket=gen_random_uuid(),expires_at=statement_timestamp()+interval '5 minutes'
      WHERE submission_id=md5('1')::uuid;
    RAISE EXCEPTION 'scan ticket moved to another submission';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'scan retry must retain submission and rotate ticket' THEN RAISE; END IF;
  END;
  IF registry.claim_pending_scan(NULL)::jsonb->>'id' IS DISTINCT FROM md5('3')::uuid::text THEN
    RAISE EXCEPTION 'an expired lease was retried ahead of an unattempted version';
  END IF;
  IF registry.claim_pending_scan(NULL)::jsonb->>'id' IS DISTINCT FROM md5('2')::uuid::text THEN
    RAISE EXCEPTION 'the oldest expired lease was skipped';
  END IF;
END $$;
ROLLBACK TO queue_order;
RELEASE SAVEPOINT queue_order;
SELECT registry.claim_pending_scan(md5('1')::uuid)::jsonb->>'ticket' AS ticket_one \gset
SELECT registry.claim_pending_scan(md5('2')::uuid)::jsonb->>'ticket' AS ticket_two \gset
DO $$ BEGIN
  IF registry.claim_pending_scan(md5('1')::uuid) IS NOT NULL OR
     registry.record_scan(md5('1')::uuid,gen_random_uuid(),'11111111-1111-4111-8111-111111111111@sha256:de07230359089e8f569ead2e04c1018ddd55d2f7fafcddf4ae26517e63aa3765','accepted') IS NOT NULL
  THEN RAISE EXCEPTION 'duplicate scan claim or stale writer'; END IF;
END $$;
-- Even a valid live lease cannot attest under a revision the operator has not enabled.
SELECT pg_temp.require_denied(format('SELECT registry.record_scan(%L,%L,%L,%L)',md5('1')::uuid,:'ticket_one','unconfigured','accepted'));
SELECT pg_temp.require_denied(format('SELECT registry.record_scan(%L,%L,%L,%L)',md5('1')::uuid,:'ticket_one','11111111-1111-4111-8111-111111111111@sha256:de07230359089e8f569ead2e04c1018ddd55d2f7fafcddf4ae26517e63aa3765','accepted'));
RESET SESSION AUTHORIZATION;
SELECT registry.configure_scan_revision('11111111-1111-4111-8111-111111111111@sha256:de07230359089e8f569ead2e04c1018ddd55d2f7fafcddf4ae26517e63aa3765');
GRANT INSERT,UPDATE,DELETE ON scan_configuration TO registry_scan_worker;
SET LOCAL SESSION AUTHORIZATION registry_scan_worker;
SELECT pg_temp.require_denied($cmd$SELECT registry.configure_scan_revision(NULL)$cmd$);
SELECT pg_temp.require_denied('INSERT INTO scan_configuration VALUES (1,''11111111-1111-4111-8111-111111111111@sha256:de07230359089e8f569ead2e04c1018ddd55d2f7fafcddf4ae26517e63aa3765'')');
SELECT pg_temp.require_denied(format('SELECT registry.record_scan(%L,%L,%L,%L)',md5('1')::uuid,:'ticket_one',replace('11111111-1111-4111-8111-111111111111@sha256:de07230359089e8f569ead2e04c1018ddd55d2f7fafcddf4ae26517e63aa3765','11111111-','22222222-'),'accepted'));
SELECT registry.record_scan(md5('1')::uuid,:'ticket_one','11111111-1111-4111-8111-111111111111@sha256:de07230359089e8f569ead2e04c1018ddd55d2f7fafcddf4ae26517e63aa3765','accepted'), registry.record_scan(md5('2')::uuid,:'ticket_two','11111111-1111-4111-8111-111111111111@sha256:de07230359089e8f569ead2e04c1018ddd55d2f7fafcddf4ae26517e63aa3765','["blocked capability"]');
SAVEPOINT recorded_ticket;
RESET SESSION AUTHORIZATION;
DO $$ BEGIN
  BEGIN
    UPDATE registry.scan_claims SET ticket=gen_random_uuid() WHERE submission_id=md5('1')::uuid;
    RAISE EXCEPTION 'recorded scan lost its ticket';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
END $$;
ROLLBACK TO recorded_ticket;
RELEASE SAVEPOINT recorded_ticket;
DO $$ BEGIN
  IF registry.frozen_scan_job(md5('1')::uuid)::jsonb ->> 'dir' IS DISTINCT FROM '@team/one/1.1'
    OR registry.completed_scan(md5('1')::uuid) IS DISTINCT FROM md5('1')::uuid
    OR registry.completed_scan(md5('3')::uuid) IS NOT NULL THEN RAISE EXCEPTION 'incorrect durable scan status'; END IF;
END $$;
SELECT registry.claim_pending_scan(NULL)::jsonb->>'ticket' AS ticket_three \gset
SAVEPOINT disable_scan;
RESET SESSION AUTHORIZATION;
SELECT registry.configure_scan_revision(NULL);
SET LOCAL SESSION AUTHORIZATION registry_scan_worker;
SELECT pg_temp.require_denied(format('SELECT registry.record_scan(%L,%L,%L,%L)',md5('3')::uuid,:'ticket_three','11111111-1111-4111-8111-111111111111@sha256:de07230359089e8f569ead2e04c1018ddd55d2f7fafcddf4ae26517e63aa3765','accepted'));
ROLLBACK TO disable_scan;
RELEASE SAVEPOINT disable_scan;
SELECT pg_temp.require_denied(format('SELECT registry.record_scan(%L,%L,%L,%L)',md5('3')::uuid,:'ticket_three','11111111-1111-4111-8111-111111111111@sha256:de07230359089e8f569ead2e04c1018ddd55d2f7fafcddf4ae26517e63aa3765',invalid))
FROM unnest(ARRAY['[]','[" "]','[1]','[["nested"]]']) invalid;
SET LOCAL SESSION AUTHORIZATION registry_session_runtime;
SET LOCAL registry.session_issuer = 'issuer';
SELECT set_config('registry.session_subject',md5('subject')::uuid::text,true),
       set_config('registry.session_digest','sha256:'||repeat('c',64),true);
SET LOCAL registry.session_provider = '123';
DO $$ BEGIN
  IF registry.publication_receipt(md5('1')::uuid)::jsonb->>'packageId' IS DISTINCT FROM md5('pkg')::uuid::text
    OR registry.publication_receipt(md5('1')::uuid)::jsonb->>'canApprove' IS DISTINCT FROM 'false'
    OR registry.publication_receipt(md5('2')::uuid)::jsonb->'messages' IS DISTINCT FROM '["blocked capability"]'::jsonb
    OR registry.publication_receipt(md5('3')::uuid)::jsonb->>'status' IS DISTINCT FROM 'pending-scan'
    THEN RAISE EXCEPTION 'incorrect publisher receipt'; END IF;
END $$;
-- Requests use the same Git ref grammar as the binding. Roll back each valid sample.
DO $$
DECLARE name text;
BEGIN
  FOREACH name IN ARRAY ARRAY['/main','main/','main//next','HEAD','-option','.hidden','a/.hidden',
      'end.','a.lock','a.lock/b','a..b','a b','a~b',repeat('a',256)] LOOP
    BEGIN
      PERFORM registry.request_binding_check(md5('pkg')::uuid,42,name,'');
      RAISE EXCEPTION 'invalid branch admitted: %',name;
    EXCEPTION WHEN check_violation THEN NULL;
    END;
  END LOOP;
  FOREACH name IN ARRAY ARRAY['main','Release/V1.2','a./b','a.locked/b','release/-2',repeat('a',255)] LOOP
    BEGIN
      IF registry.request_binding_check(md5('pkg')::uuid,42,name,'') IS DISTINCT FROM 'new' THEN
        RAISE EXCEPTION 'valid branch refused: %',name; END IF;
      RAISE SQLSTATE 'ZX001';
    EXCEPTION WHEN SQLSTATE 'ZX001' THEN NULL;
    END;
  END LOOP;
END $$;
SAVEPOINT intent_authority;
RESET SESSION AUTHORIZATION;
DELETE FROM registry.package_repositories WHERE package_id=md5('pkg')::uuid;
INSERT INTO registry.repository_binding_checks(id,package_id,principal_id,github_account,repository_id,branch,subdirectory,authority_epoch,requested_at,verdict,decided_at)
VALUES(gen_random_uuid(),md5('pkg')::uuid,md5('alice')::uuid,'123',41,'main','',1,now()-interval '10 minutes',true,now()-interval '9 minutes');
SET LOCAL SESSION AUTHORIZATION registry_session_runtime;
DO $$ BEGIN
  IF registry.bind_repository(md5('pkg')::uuid,41,'main','') IS NOT NULL
    OR registry.bind_repository(md5('pkg')::uuid,42,'main','') IS NOT NULL
    OR registry.request_binding_check(md5('pkg')::uuid,42,'main','') IS DISTINCT FROM 'new'
    OR registry.request_binding_check(md5('pkg')::uuid,42,'main','') IS DISTINCT FROM 'pending'
    OR registry.bind_repository(md5('pkg')::uuid,42,'main','') IS NOT NULL THEN
    RAISE EXCEPTION 'binding did not require an independent decision';
  END IF;
END $$;
SELECT pg_temp.require_denied($q$INSERT INTO registry.package_repositories(package_id,repository_id,branch,subdirectory,bound_by,bound_at)
  VALUES(md5('pkg')::uuid,42,'main','',md5('alice')::uuid,statement_timestamp())$q$);
UPDATE registry.repository_binding_checks SET verdict=true,decided_at=statement_timestamp();
SELECT pg_temp.require_denied($q$SELECT registry.decide_binding_check(gen_random_uuid(),true)$q$);
SET LOCAL SESSION AUTHORIZATION registry_publication_collector;
DO $$
DECLARE check_record jsonb := registry.pending_binding_check()::jsonb;
BEGIN
  IF check_record->>'repositoryId' IS DISTINCT FROM '42' OR check_record->>'account' IS DISTINCT FROM '123'
    OR registry.decide_binding_check((check_record->>'id')::uuid,true) IS NULL
    OR registry.decide_binding_check((check_record->>'id')::uuid,false) IS NOT NULL THEN
    RAISE EXCEPTION 'collector could not attest the exact check once';
  END IF;
END $$;
SET LOCAL SESSION AUTHORIZATION registry_session_runtime;
DO $$ BEGIN
  IF registry.bind_repository(md5('pkg')::uuid,43,'main','') IS NOT NULL
    OR registry.bind_repository(md5('pkg')::uuid,42,'other','') IS NOT NULL
    OR registry.bind_repository(md5('pkg')::uuid,42,'main','other') IS NOT NULL
    OR registry.request_binding_check(md5('pkg')::uuid,42,'main','') IS DISTINCT FROM 'verified' THEN
    RAISE EXCEPTION 'a different binding accepted or consumed the evidence';
  END IF;
END $$;
SELECT registry.bind_repository(md5('pkg')::uuid,42,'main','');
DO $$ BEGIN
  IF registry.bind_repository(md5('pkg')::uuid,42,'main','') IS NOT NULL
    OR (SELECT count(*) FROM registry.repository_binding_checks WHERE consumed_at IS NOT NULL) <> 1 THEN
    RAISE EXCEPTION 'a binding verification was consumed more than once';
  END IF;
END $$;
RESET SESSION AUTHORIZATION;
SAVEPOINT binding_stale_queue;
INSERT INTO registry.repository_binding_checks(id,package_id,principal_id,github_account,repository_id,branch,subdirectory,authority_epoch,requested_at)
VALUES(gen_random_uuid(),md5('pkg')::uuid,md5('alice')::uuid,'123',42,'main','expired-stale',1,now()-interval '6 minutes');
SET LOCAL SESSION AUTHORIZATION registry_session_runtime;
SELECT registry.request_binding_check(md5('pkg')::uuid,42,'main','fresh-after-stale');
SET LOCAL SESSION AUTHORIZATION registry_publication_collector;
DO $$
DECLARE next_check jsonb := registry.pending_binding_check()::jsonb;
BEGIN
  IF (SELECT c.subdirectory FROM registry.repository_binding_checks c WHERE c.id=(next_check->>'id')::uuid) IS DISTINCT FROM 'fresh-after-stale' THEN
    RAISE EXCEPTION 'expired undecided binding check blocked fresh pending check';
  END IF;
END $$;
RESET SESSION AUTHORIZATION;
INSERT INTO registry.repository_binding_checks(id,package_id,principal_id,github_account,repository_id,branch,subdirectory,authority_epoch,requested_at)
VALUES(gen_random_uuid(),md5('pkg')::uuid,md5('alice')::uuid,'123',42,'main','aged-pending',1,statement_timestamp()-interval '20 seconds');
SET LOCAL SESSION AUTHORIZATION registry_session_runtime;
DO $$ BEGIN
  IF registry.request_binding_check(md5('pkg')::uuid,42,'main','aged-pending') IS DISTINCT FROM 'retry' THEN
    RAISE EXCEPTION 'undecided pending check aged >= 15s did not answer retry';
  END IF;
END $$;
RESET SESSION AUTHORIZATION;
ROLLBACK TO SAVEPOINT binding_stale_queue;
RELEASE SAVEPOINT binding_stale_queue;
UPDATE package_permissions SET state='revoked' WHERE id=md5('grant')::uuid;
SET LOCAL SESSION AUTHORIZATION registry_session_runtime;
SELECT pg_temp.require_denied('SELECT registry.request_release(md5(''pkg'')::uuid,repeat(''a'',40),1,4)');
RESET SESSION AUTHORIZATION;
UPDATE package_permissions SET state='active', membership_authority_epoch=2 WHERE id=md5('grant')::uuid;
SET LOCAL SESSION AUTHORIZATION registry_session_runtime;
SELECT pg_temp.require_denied('SELECT registry.request_release(md5(''pkg'')::uuid,repeat(''a'',40),1,4)');
RESET SESSION AUTHORIZATION;
UPDATE package_permissions SET membership_authority_epoch=1 WHERE id=md5('grant')::uuid;
SET LOCAL SESSION AUTHORIZATION registry_session_runtime;
DO $$ BEGIN
  IF registry.request_release(md5('pkg')::uuid,repeat('a',40),1,4) IS NULL THEN
    RAISE EXCEPTION 'valid publisher could not reserve the version after denied attempts';
  END IF;
END $$;
-- A version someone already reserved never dead-ends the publisher: the registry takes the next free ordinal
-- of the same epoch, under the package lock. A higher free ordinal is kept as asked; asking again for a commit
-- already reserved hands back that same intent.
DO $$
DECLARE taken uuid; ahead uuid; fresh uuid; breaking uuid; again uuid;
  top bigint := (SELECT max(ordinal) FROM registry.release_intents WHERE package_id=md5('pkg')::uuid AND epoch=1);
BEGIN
  taken := registry.request_release(md5('pkg')::uuid,repeat('1',40),1,1);
  ahead := registry.request_release(md5('pkg')::uuid,repeat('2',40),1,top+5);
  fresh := registry.request_release(md5('pkg')::uuid,repeat('3',40),1,2);
  breaking := registry.request_release(md5('pkg')::uuid,repeat('4',40),2,1);
  again := registry.request_release(md5('pkg')::uuid,repeat('5',40),2,1);
  IF top IS NULL OR taken IS NULL OR (SELECT ordinal FROM registry.release_intents WHERE id=taken) IS DISTINCT FROM top+1
    OR NOT EXISTS (SELECT FROM registry.release_intents i JOIN registry.package_repositories r
      ON r.package_id=i.package_id AND r.binding_check_id=i.binding_check_id WHERE i.id=taken)
    OR (SELECT ordinal FROM registry.release_intents WHERE id=ahead) IS DISTINCT FROM top+5
    OR (SELECT ordinal FROM registry.release_intents WHERE id=fresh) IS DISTINCT FROM top+6
    OR (SELECT epoch||'.'||ordinal FROM registry.release_intents WHERE id=breaking) IS DISTINCT FROM '2.1'
    OR (SELECT epoch||'.'||ordinal FROM registry.release_intents WHERE id=again) IS DISTINCT FROM '2.2'
    OR (SELECT commit_sha FROM registry.release_intents WHERE id=taken) IS DISTINCT FROM repeat('1',40)
    OR registry.request_release(md5('pkg')::uuid,repeat('1',40),1,7) IS DISTINCT FROM taken
    OR (SELECT count(*) FROM registry.release_intents WHERE commit_sha=repeat('1',40)) <> 1
    THEN RAISE EXCEPTION 'a taken version dead-ended the release instead of taking the next free ordinal'; END IF;
END $$;
-- Existing bindings have no account until their original administrator confirms the exact tuple.
RESET SESSION AUTHORIZATION;
UPDATE registry.package_repositories SET binding_check_id=NULL WHERE package_id=md5('pkg')::uuid;
INSERT INTO registry.release_intents(id,package_id,publisher_id,repository_id,commit_sha,epoch,ordinal,requested_at,authorized_at,credential_id,authenticator_data,client_data_json,signature)
VALUES(md5('legacy-bound-intent')::uuid,md5('pkg')::uuid,md5('alice')::uuid,42,repeat('d',40),1,20,statement_timestamp(),statement_timestamp(),md5('alice-key')::uuid,repeat('A',50),repeat('A',20),repeat('A',8));
-- The passkey ceremony that authorized it: a consumed release challenge over the signed payload.
INSERT INTO registry.webauthn_challenges (id,principal_id,purpose,intent_id,challenge,expires_at,consumed_at,payload)
SELECT md5('release-legacy')::uuid,md5('alice')::uuid,'release',id,repeat('C',43),authorized_at+interval '5 minutes',authorized_at,'{}'
FROM registry.release_intents WHERE id=md5('legacy-bound-intent')::uuid;
DELETE FROM registry.repository_binding_accounts WHERE package_id=md5('pkg')::uuid;
SET LOCAL SESSION AUTHORIZATION registry_publication_collector;
DO $$ BEGIN
  IF registry.pending_release_intent() IS NOT NULL THEN RAISE EXCEPTION 'unconfirmed binding reached collector'; END IF;
END $$;
SET LOCAL SESSION AUTHORIZATION registry_session_runtime;
SELECT pg_temp.require_denied($q$INSERT INTO registry.repository_binding_accounts VALUES (md5('pkg')::uuid,'999')$q$);
SELECT registry.request_binding_check(md5('pkg')::uuid,42,'main','');
SET LOCAL SESSION AUTHORIZATION registry_publication_collector;
SELECT registry.decide_binding_check((registry.pending_binding_check()::jsonb->>'id')::uuid,true);
SET LOCAL SESSION AUTHORIZATION registry_session_runtime;
DO $$ BEGIN
  IF registry.account_listing()::jsonb->'packages'->0->>'bound' IS DISTINCT FROM 'false' THEN
    RAISE EXCEPTION 'original binder cannot see that account confirmation is needed'; END IF;
  IF registry.bind_repository(md5('pkg')::uuid,43,'main','') IS NOT NULL
     OR registry.bind_repository(md5('pkg')::uuid,42,'other','') IS NOT NULL
     OR registry.bind_repository(md5('pkg')::uuid,42,'main','other') IS NOT NULL
     OR registry.bind_repository(md5('pkg')::uuid,42,'main','') IS DISTINCT FROM md5('pkg')::uuid
     OR registry.bind_repository(md5('pkg')::uuid,42,'main','') IS NOT NULL
    THEN RAISE EXCEPTION 'incorrect legacy binding confirmation'; END IF;
  IF registry.account_listing()::jsonb->'packages'->0->>'bound' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'exact binding confirmation missing from account listing'; END IF;
  -- #218: a bound package no workflow may release from says so in the console.
  IF registry.account_listing()::jsonb->'packages'->0->>'workflowGranted' IS DISTINCT FROM 'false' THEN
    RAISE EXCEPTION 'an ungranted package must list workflowGranted false'; END IF;
END $$;
SET LOCAL SESSION AUTHORIZATION registry_publication_collector;
DO $$ BEGIN
  IF registry.pending_release_intent()::jsonb->>'bindingAccount' IS DISTINCT FROM '123' THEN
    RAISE EXCEPTION 'collector did not receive original administrator account'; END IF;
END $$;
ROLLBACK TO intent_authority;
RELEASE SAVEPOINT intent_authority;
\ir cosign.sql
\ir review_isolation.sql
SET LOCAL registry.session_provider = 'revoked-identity';
DO $$ BEGIN
  IF registry.publication_receipt(md5('2')::uuid) IS NOT NULL THEN RAISE EXCEPTION 'unauthorized receipt'; END IF;
END $$;
SET LOCAL registry.session_provider = '123';
DO $$ BEGIN
  BEGIN
    UPDATE browser_sessions SET started_at=started_at-interval '1 second';
    RAISE EXCEPTION 'immutable timestamp changed';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'browser session identity and start time are immutable' THEN RAISE; END IF;
  END;
END $$;
SELECT pg_temp.require_denied('SELECT pg_temp.approve(1)');
SELECT pg_temp.require_denied('INSERT INTO release_reviewers VALUES (md5(''alice'')::uuid)');
SELECT pg_temp.require_denied($cmd$SELECT registry.release_reviewer_candidate('issuer','123')$cmd$);
SELECT pg_temp.require_denied($cmd$SELECT registry.appoint_release_reviewer(md5('alice')::uuid,'issuer','123')$cmd$);
RESET SESSION AUTHORIZATION;
DO $$ BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname LIKE 'registry\_%' AND rolname <> current_user AND rolcanlogin AND
      (has_function_privilege(oid, 'registry.release_reviewer_candidate(text,text)', 'execute') OR
       has_function_privilege(oid, 'registry.appoint_release_reviewer(uuid,text,text)', 'execute') OR
       has_function_privilege(oid, 'registry.remove_release_reviewer(uuid)', 'execute')))
    THEN RAISE EXCEPTION 'reviewer administration granted to runtime login'; END IF;
  IF registry.release_reviewer_candidate('issuer','123') IS DISTINCT FROM md5('alice')::uuid
     OR registry.release_reviewer_candidate('foreign','123') IS NOT NULL THEN
    RAISE EXCEPTION 'reviewer lookup returned incorrect binding';
  END IF;
  UPDATE registry.auth_bindings SET state='revoked' WHERE id=md5('binding')::uuid;
  IF registry.release_reviewer_candidate('issuer','123') IS NOT NULL
     OR registry.appoint_release_reviewer(md5('alice')::uuid,'issuer','123') IS NOT NULL
    THEN RAISE EXCEPTION 'revoked binding enrolled as reviewer'; END IF;
  UPDATE registry.auth_bindings SET state='active' WHERE id=md5('binding')::uuid;
  UPDATE registry.principals SET state='suspended' WHERE id=md5('alice')::uuid;
  IF registry.release_reviewer_candidate('issuer','123') IS NOT NULL
    THEN RAISE EXCEPTION 'suspended person offered as reviewer candidate'; END IF;
  IF registry.appoint_release_reviewer(md5('alice')::uuid,'issuer','123') IS NOT NULL
    THEN RAISE EXCEPTION 'suspended person enrolled as reviewer'; END IF;
  UPDATE registry.principals SET state='active' WHERE id=md5('alice')::uuid;
  IF registry.appoint_release_reviewer(md5('alice')::uuid,'issuer','456') IS NOT NULL
    OR registry.appoint_release_reviewer(md5('alice')::uuid,'foreign','123') IS NOT NULL
    OR registry.appoint_release_reviewer(md5('other')::uuid,'issuer','123') IS NOT NULL
    THEN RAISE EXCEPTION 'incorrect reviewer binding accepted'; END IF;
  IF registry.appoint_release_reviewer(md5('alice')::uuid,'issuer','123') IS DISTINCT FROM md5('alice')::uuid
    OR registry.appoint_release_reviewer(md5('alice')::uuid,'issuer','123') IS DISTINCT FROM md5('alice')::uuid
    THEN RAISE EXCEPTION 'reviewer enrollment or retry failed'; END IF;
END $$;
SET LOCAL SESSION AUTHORIZATION registry_session_runtime;
DO $$
DECLARE queue jsonb := registry.account_listing()::jsonb->'readyReviews';
BEGIN
  IF jsonb_array_length(queue) IS DISTINCT FROM 1
    OR (queue->0) - 'digest' - 'scannedAt' - 'signedBy' - 'run' - 'workflowGranted' IS DISTINCT FROM jsonb_build_object('id',md5('1')::uuid,'key','@team/one','epoch',1,'ordinal',1)
    OR queue->0->>'workflowGranted' IS DISTINCT FROM 'false' 
    THEN RAISE EXCEPTION 'review queue must contain only the accepted pending package: %',queue; END IF;
  -- The approvals dashboard shows what is approved, when it was scanned and how it was signed [PLAN-REVIEW-NOTIFY].
  IF queue->0->>'digest' IS DISTINCT FROM (SELECT digest FROM registry.review_submissions WHERE id=md5('1')::uuid)
    OR queue->0->>'scannedAt' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$'
    OR queue->0->>'signedBy' NOT IN ('passkey','workflow','') OR queue->0->'run' IS NULL
    THEN RAISE EXCEPTION 'review queue lacks the digest, scan time or signing evidence: %',queue; END IF;
  -- #218: package admin sees workflowGranted false on publication_receipt while no grant exists.
  IF registry.publication_receipt(md5('1')::uuid)::jsonb->>'workflowGranted' IS DISTINCT FROM 'false'
    THEN RAISE EXCEPTION 'admin publication_receipt must report workflowGranted false before grant'; END IF;
END $$;
-- #218: a reviewer who does not administer the package (non-admin member or external reviewer) cannot grant
-- a workflow for it and must not see a false "not granted" notice on /approvals/ or publication_receipt.
SAVEPOINT reviewer_workflow_granted;
RESET SESSION AUTHORIZATION;
INSERT INTO principals VALUES (md5('wren')::uuid,'human','active',1,now());
INSERT INTO auth_bindings (id,principal_id,issuer,provider,provider_subject,auth_subject,state,verified_at)
  VALUES (md5('wren-binding')::uuid,md5('wren')::uuid,'issuer','github','789',md5('wren-subject')::uuid,'active',now());
INSERT INTO browser_sessions (id,cookie_digest,binding_id,principal_id,credential_epoch,token_envelope,started_at,last_used_at)
  VALUES (md5('wren-session')::uuid,'sha256:'||repeat('7',64),md5('wren-binding')::uuid,md5('wren')::uuid,1,'sealed',now(),now());
SELECT registry.appoint_release_reviewer(md5('wren')::uuid,'issuer','789');
SET LOCAL SESSION AUTHORIZATION registry_session_runtime;
SET LOCAL registry.session_provider = '789';
SELECT set_config('registry.session_subject',md5('wren-subject')::uuid::text,true),
       set_config('registry.session_digest','sha256:'||repeat('7',64),true);
DO $$
BEGIN
  IF registry.publication_receipt(md5('1')::uuid)::jsonb->>'workflowGranted' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'external reviewer must still get publication_receipt with workflowGranted true'; END IF;
END $$;
RESET SESSION AUTHORIZATION;
INSERT INTO memberships VALUES (md5('wren-member')::uuid,md5('org')::uuid,md5('wren')::uuid,'member','human','active',1,now());
SET LOCAL SESSION AUTHORIZATION registry_session_runtime;
DO $$
DECLARE q jsonb := registry.account_listing()::jsonb->'readyReviews';
BEGIN
  IF jsonb_array_length(q) IS DISTINCT FROM 1 OR q->0->>'workflowGranted' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'non-admin reviewer must not get workflowGranted false on readyReviews: %', q; END IF;
  IF registry.publication_receipt(md5('1')::uuid)::jsonb->>'workflowGranted' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'non-admin reviewer must not get workflowGranted false on publication_receipt'; END IF;
END $$;
ROLLBACK TO reviewer_workflow_granted;
RELEASE SAVEPOINT reviewer_workflow_granted;
SET LOCAL SESSION AUTHORIZATION registry_session_runtime;
-- A version superseded by a newer published one leaves the approval queue: approving it would only
-- publish an older release than the one already live (#154).
SAVEPOINT superseded;
RESET SESSION AUTHORIZATION;
-- Only the queue is under test: the newer submission and release stand in for a published one, foreign keys off
-- for this rolled-back fixture alone.
SET LOCAL session_replication_role = replica;
CREATE TEMP TABLE newer_submission AS SELECT * FROM registry.review_submissions WHERE id = md5('1')::uuid;
UPDATE newer_submission SET id = md5('newer')::uuid, ordinal = ordinal + 1, digest = 'sha256:'||repeat('e',64);
INSERT INTO registry.review_submissions SELECT * FROM newer_submission;
INSERT INTO registry.releases (id, organization_id, package_id, epoch, ordinal, digest, publisher_principal_id, publisher_name,
  license_expression, summary, keywords, warnings, notices, state, published_at)
SELECT j.id, p.organization_id, j.package_id, j.epoch, j.ordinal, j.digest, j.publisher_id,
  'Alice', 'MIT', 'Newer', '[]', '[]', '[]', 'eligible', statement_timestamp()
FROM newer_submission j JOIN registry.packages p ON p.id = j.package_id;
SET LOCAL session_replication_role = origin;
SET LOCAL SESSION AUTHORIZATION registry_session_runtime;
DO $$ BEGIN
  IF registry.account_listing()::jsonb->'readyReviews' IS DISTINCT FROM '[]'::jsonb
    THEN RAISE EXCEPTION 'superseded version still offered for approval: %', registry.account_listing()::jsonb->'readyReviews'; END IF;
END $$;
ROLLBACK TO superseded;
RELEASE SAVEPOINT superseded;
-- Permission and browser identity are rechecked at the table on every approval.
CREATE FUNCTION pg_temp.expect_closed_review() RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF registry.approve_submission(md5('1')::uuid,'sha256:'||repeat('1',64)) IS NOT NULL
    THEN RAISE EXCEPTION 'approval succeeded after review authority lapsed'; END IF;
  IF COALESCE(registry.account_listing()::jsonb->'readyReviews','[]'::jsonb) <> '[]'::jsonb
    THEN RAISE EXCEPTION 'review queue exposed after authority lapsed'; END IF;
  PERFORM pg_temp.require_denied('SELECT pg_temp.approve(1)');
END $$;
SAVEPOINT live_reviewer;
RESET SESSION AUTHORIZATION;
SELECT registry.remove_release_reviewer(md5('alice')::uuid);
SET LOCAL SESSION AUTHORIZATION registry_session_runtime;
SELECT pg_temp.expect_closed_review();
ROLLBACK TO live_reviewer;
RESET SESSION AUTHORIZATION;
UPDATE browser_sessions SET revoked_at=statement_timestamp(),token_envelope=NULL WHERE id=md5('session')::uuid;
SET LOCAL SESSION AUTHORIZATION registry_session_runtime;
SELECT pg_temp.expect_closed_review();
ROLLBACK TO live_reviewer;
RELEASE SAVEPOINT live_reviewer;
DO $$ BEGIN
  IF registry.approve_submission(md5('1')::uuid,'sha256:'||repeat('9',64)) IS NOT NULL OR
     registry.approve_submission(md5('1')::uuid,'sha256:'||repeat('1',64)) IS DISTINCT FROM md5('1')::uuid OR
     registry.approve_submission(md5('2')::uuid,'sha256:'||repeat('2',64)) IS NOT NULL
  THEN RAISE EXCEPTION 'approval routine accepted the wrong receipt or refused the approved version'; END IF;
  IF registry.account_listing()::jsonb->'readyReviews' IS DISTINCT FROM '[]'::jsonb
    THEN RAISE EXCEPTION 'approved release remained in queue'; END IF;
END $$;
DO $$ BEGIN
  IF registry.approve_submission(md5('1')::uuid,'sha256:'||repeat('1',64)) IS DISTINCT FROM md5('1')::uuid
    THEN RAISE EXCEPTION 'lost response retry failed'; END IF;
  IF (SELECT count(*) FROM review_submissions) <> 3 THEN RAISE EXCEPTION 'missing review candidates'; END IF;
END $$;
SELECT pg_temp.require_denied('SELECT pg_temp.approve(2)'), pg_temp.require_denied('SELECT pg_temp.approve(3)');
SELECT pg_temp.require_denied('INSERT INTO review_scans VALUES (md5(''3'')::uuid,gen_random_uuid(),''fake'',''accepted'',statement_timestamp())');
DELETE FROM release_approvals;
UPDATE review_submissions SET ordinal=99;
RESET SESSION AUTHORIZATION;
DO $$ BEGIN
  IF (SELECT count(*) FROM release_approvals) <> 1 OR EXISTS (SELECT FROM review_submissions WHERE ordinal=99)
  THEN RAISE EXCEPTION 'immutable decision or submission changed'; END IF;
END $$;
-- An approval cannot publish before the collector independently rechecks GitHub.
SAVEPOINT legacy_source_receipt;
DELETE FROM publication_source_authorities WHERE intent_id=md5('1')::uuid;
SET LOCAL SESSION AUTHORIZATION registry_session_runtime;
DO $$
DECLARE receipt jsonb := registry.publication_receipt(md5('1')::uuid)::jsonb;
BEGIN
  IF receipt->>'status' IS DISTINCT FROM 'resubmit-source' OR receipt->>'canApprove' IS DISTINCT FROM 'false' THEN
    RAISE EXCEPTION 'a legacy unpublished receipt did not ask for resubmission: %',receipt; END IF;
END $$;
ROLLBACK TO legacy_source_receipt;
RELEASE SAVEPOINT legacy_source_receipt;
SET LOCAL SESSION AUTHORIZATION registry_scan_worker;
SELECT pg_temp.require_denied('SELECT registry.publish_approved_release(md5(''1'')::uuid,''MIT'',''Test package'',''[]'',''[]'')');
SELECT pg_temp.require_denied('SELECT registry.claim_publication_source_check()');
RESET SESSION AUTHORIZATION;
INSERT INTO repository_binding_accounts VALUES(md5('pkg')::uuid,'123');
-- An approved version whose content is already released never publishes, so rechecking it would only wake a scanner.
SAVEPOINT released_content;
SET LOCAL session_replication_role = replica;
INSERT INTO registry.releases (id, organization_id, package_id, epoch, ordinal, digest, publisher_principal_id, publisher_name,
  license_expression, summary, keywords, warnings, notices, state, published_at)
SELECT md5('twin')::uuid, p.organization_id, j.package_id, j.epoch, j.ordinal + 1, j.digest, j.publisher_id,
  'Team', 'MIT', 'Test package', '[]', '[]', '[]', 'eligible', now()
FROM registry.review_submissions j JOIN registry.packages p ON p.id = j.package_id WHERE j.id = md5('1')::uuid;
SET LOCAL session_replication_role = origin;
SET LOCAL SESSION AUTHORIZATION registry_publication_collector;
DO $$ BEGIN
  IF registry.claim_publication_source_check() IS NOT NULL THEN
    RAISE EXCEPTION 'an approved version with released content was rechecked'; END IF;
END $$;
ROLLBACK TO released_content;
RELEASE SAVEPOINT released_content;
SET LOCAL SESSION AUTHORIZATION registry_publication_collector;
DO $$
DECLARE job jsonb := registry.claim_publication_source_check()::jsonb; ticket uuid := (job->>'ticket')::uuid;
BEGIN
  IF job->>'id' IS DISTINCT FROM md5('1')::uuid::text OR job->>'ownerId' IS DISTINCT FROM '98'
     OR job->>'installationId' IS DISTINCT FROM '88' OR job->>'bindingAccount' IS DISTINCT FROM '123'
     OR job->>'commit' IS DISTINCT FROM repeat('a',40) OR job->>'branch' IS DISTINCT FROM 'main' THEN
    RAISE EXCEPTION 'incorrect post-approval recheck identity'; END IF;
  IF registry.claim_publication_source_check() IS NOT NULL
     OR registry.verify_publication_source(md5('1')::uuid,gen_random_uuid(),98,88) IS NOT NULL
     OR registry.verify_publication_source(md5('1')::uuid,ticket,99,88) IS NOT NULL
     OR registry.verify_publication_source(md5('1')::uuid,ticket,98,89) IS NOT NULL
     OR registry.verify_publication_source(md5('1')::uuid,ticket,98,88) IS DISTINCT FROM md5('1')::uuid
     OR registry.verify_publication_source(md5('1')::uuid,ticket,98,88) IS NOT NULL THEN
    RAISE EXCEPTION 'the source check accepted a changed identity or replay'; END IF;
END $$;
RESET SESSION AUTHORIZATION;
-- #193: a source check verified before the scanner staged the version never publishes it; only a recheck that
-- started after the stage, verified within two minutes, does. For 15 minutes the stage keeps other scanners off it.
SAVEPOINT staged_source_check;
SET LOCAL SESSION AUTHORIZATION registry_scan_worker;
DO $$ BEGIN
  IF registry.publication_ready(md5('1')::uuid) OR registry.stage_publication(md5('2')::uuid) IS NOT NULL THEN
    RAISE EXCEPTION 'an unstaged or unapproved version could be staged or published'; END IF;
  IF registry.stage_publication(md5('1')::uuid) IS DISTINCT FROM md5('1')::uuid THEN RAISE EXCEPTION 'an approved version could not be staged'; END IF;
  IF registry.stage_publication(md5('1')::uuid) IS NOT NULL THEN RAISE EXCEPTION 'a live stage was taken twice'; END IF;
  IF registry.approved_release_job() IS NOT NULL THEN RAISE EXCEPTION 'a staged version stayed queued for another scanner'; END IF;
  IF registry.publication_ready(md5('1')::uuid) THEN RAISE EXCEPTION 'a check from before the stage made the version publishable'; END IF;
  UPDATE registry.publication_stages SET staged_at=statement_timestamp()-interval '1 hour';
  IF FOUND THEN RAISE EXCEPTION 'a scanner backdated its stage'; END IF;
END $$;
SELECT pg_temp.require_denied('SELECT registry.publish_approved_release(md5(''1'')::uuid,''MIT'',''Test package'',''[]'',''[]'')');
SELECT pg_temp.require_denied('UPDATE registry.publication_source_authorities SET verified_at=statement_timestamp()');
SELECT pg_temp.require_denied($q$INSERT INTO registry.publication_stages VALUES(md5('1')::uuid,statement_timestamp()-interval '1 hour')$q$);
SET LOCAL SESSION AUTHORIZATION registry_publication_collector;
SELECT pg_temp.require_denied('SELECT registry.stage_publication(md5(''1'')::uuid)');
DO $$
DECLARE ticket uuid := (registry.claim_publication_source_check()::jsonb->>'ticket')::uuid;
BEGIN
  IF ticket IS NULL OR registry.claim_publication_source_check() IS NOT NULL
     OR registry.verify_publication_source(md5('1')::uuid,ticket,98,88) IS DISTINCT FROM md5('1')::uuid THEN
    RAISE EXCEPTION 'a staged version waiting on its recheck was not claimed at once, or was claimed twice'; END IF;
END $$;
SET LOCAL SESSION AUTHORIZATION registry_scan_worker;
DO $$ BEGIN
  IF NOT registry.publication_ready(md5('1')::uuid) THEN RAISE EXCEPTION 'a recheck after the stage did not make it ready'; END IF;
END $$;
RESET SESSION AUTHORIZATION;
UPDATE publication_stages SET staged_at=staged_at-interval '16 minutes';
SET LOCAL SESSION AUTHORIZATION registry_scan_worker;
DO $$ BEGIN
  IF registry.approved_release_job()::jsonb->>'id' IS DISTINCT FROM md5('1')::uuid::text THEN RAISE EXCEPTION 'an expired stage kept its version off the queue'; END IF;
  IF registry.stage_publication(md5('1')::uuid) IS DISTINCT FROM md5('1')::uuid THEN RAISE EXCEPTION 'an expired stage could not be renewed'; END IF;
  IF registry.publication_ready(md5('1')::uuid) THEN RAISE EXCEPTION 'a check from before the renewed stage published'; END IF;
END $$;
-- The two-minute window: the whole timeline moves back, then the recheck is verified 121 s ago, then 100 s ago.
RESET SESSION AUTHORIZATION;
UPDATE release_approvals SET approved_at=approved_at-interval '5 minutes' WHERE submission_id=md5('1')::uuid;
UPDATE publication_stages SET staged_at=statement_timestamp()-interval '4 minutes';
UPDATE publication_source_authorities SET check_started_at=statement_timestamp()-interval '3 minutes',verified_at=NULL WHERE intent_id=md5('1')::uuid;
UPDATE publication_source_authorities SET verified_at=statement_timestamp()-interval '121 seconds' WHERE intent_id=md5('1')::uuid;
SET LOCAL SESSION AUTHORIZATION registry_scan_worker;
DO $$ BEGIN
  IF registry.publication_ready(md5('1')::uuid) THEN RAISE EXCEPTION 'a recheck older than two minutes published'; END IF;
END $$;
SELECT pg_temp.require_denied('SELECT registry.publish_approved_release(md5(''1'')::uuid,''MIT'',''Test package'',''[]'',''[]'')');
RESET SESSION AUTHORIZATION;
UPDATE publication_source_authorities SET verified_at=NULL WHERE intent_id=md5('1')::uuid;
UPDATE publication_source_authorities SET verified_at=statement_timestamp()-interval '100 seconds' WHERE intent_id=md5('1')::uuid;
SET LOCAL SESSION AUTHORIZATION registry_scan_worker;
DO $$ BEGIN
  IF NOT registry.publication_ready(md5('1')::uuid) THEN RAISE EXCEPTION 'a recheck inside two minutes did not publish'; END IF;
END $$;
ROLLBACK TO staged_source_check;
RELEASE SAVEPOINT staged_source_check;
SAVEPOINT expired_source_check;
UPDATE publication_source_authorities SET check_started_at=statement_timestamp()-interval '12 minutes',verified_at=NULL WHERE intent_id=md5('1')::uuid;
UPDATE publication_source_authorities SET verified_at=statement_timestamp()-interval '11 minutes' WHERE intent_id=md5('1')::uuid;
SET LOCAL SESSION AUTHORIZATION registry_scan_worker;
DO $$ BEGIN
  IF registry.approved_release_job() IS NOT NULL OR registry.publication_ready(md5('1')::uuid) THEN
    RAISE EXCEPTION 'a check from before the approval reached the publication queue'; END IF;
END $$;
SELECT pg_temp.require_denied('SELECT registry.publish_approved_release(md5(''1'')::uuid,''MIT'',''Test package'',''[]'',''[]'')');
SET LOCAL SESSION AUTHORIZATION registry_publication_collector;
DO $$
DECLARE prior uuid; fresh uuid;
BEGIN
  SELECT check_id INTO prior FROM registry.publication_source_authorities WHERE intent_id=md5('1')::uuid;
  fresh := (registry.claim_publication_source_check()::jsonb->>'ticket')::uuid;
  IF fresh IS NULL OR fresh=prior OR registry.verify_publication_source(md5('1')::uuid,prior,98,88) IS NOT NULL
     OR registry.verify_publication_source(md5('1')::uuid,fresh,98,88) IS DISTINCT FROM md5('1')::uuid THEN
    RAISE EXCEPTION 'expired verification could not be renewed safely'; END IF;
END $$;
SET LOCAL SESSION AUTHORIZATION registry_scan_worker;
DO $$ BEGIN
  IF registry.approved_release_job()::jsonb->>'id' IS DISTINCT FROM md5('1')::uuid::text THEN
    RAISE EXCEPTION 'a renewed verification did not restore publication'; END IF;
END $$;
ROLLBACK TO expired_source_check;
RELEASE SAVEPOINT expired_source_check;
SAVEPOINT final_publish_authority;
UPDATE package_permissions SET state='revoked' WHERE id=md5('grant')::uuid;
SET LOCAL SESSION AUTHORIZATION registry_scan_worker;
SELECT pg_temp.require_denied('SELECT registry.publish_approved_release(md5(''1'')::uuid,''MIT'',''Test package'',''[]'',''[]'')');
DO $$ BEGIN
  IF registry.approved_release_job() IS NOT NULL THEN
    RAISE EXCEPTION 'withdrawn publication authority still occupied the publication queue';
  END IF;
END $$;
ROLLBACK TO final_publish_authority;
RELEASE SAVEPOINT final_publish_authority;
-- [PACKAGE-HOSTED-PUBLISH-FLOW] A frozen approval still depends on the exact source binding.
-- The rebind quarantine is enforced only while `osprey-extra-security` is on [PACKAGE-HOSTED-PUBLISH-CI-EXTRA-SECURITY]:
-- this block turns it on (rolled back with the savepoint); `quarantine_flag_off` checks the shipped off state.
SAVEPOINT final_binding_authority;
RESET SESSION AUTHORIZATION;
CREATE OR REPLACE FUNCTION registry.osprey_extra_security() RETURNS boolean LANGUAGE sql STABLE AS 'SELECT true';
SET LOCAL SESSION AUTHORIZATION registry_scan_worker;
DO $$ BEGIN
  IF registry.approved_release_job()::jsonb->>'id' IS DISTINCT FROM md5('1')::uuid::text THEN
    RAISE EXCEPTION 'current binding could not use its existing approval'; END IF;
END $$;
SET LOCAL SESSION AUTHORIZATION registry_session_runtime;
SELECT registry.request_binding_check(md5('pkg')::uuid,42,'main','replacement');
SET LOCAL SESSION AUTHORIZATION registry_publication_collector;
SELECT registry.decide_binding_check((registry.pending_binding_check()::jsonb->>'id')::uuid,true);
SET LOCAL SESSION AUTHORIZATION registry_session_runtime;
DO $$ BEGIN
  IF registry.bind_repository(md5('pkg')::uuid,42,'main','replacement') IS DISTINCT FROM md5('pkg')::uuid
     OR registry.request_release(md5('pkg')::uuid,repeat('a',40),1,9) IS NOT NULL THEN
    RAISE EXCEPTION 'binding did not change or its release quarantine failed'; END IF;
END $$;
SET LOCAL SESSION AUTHORIZATION registry_scan_worker;
DO $$ BEGIN
  IF registry.approved_release_job() IS NOT NULL THEN
    RAISE EXCEPTION 'rebound package retained an approval for the old source'; END IF;
END $$;
SELECT pg_temp.require_denied('SELECT registry.publish_approved_release(md5(''1'')::uuid,''MIT'',''Test package'',''[]'',''[]'')');
SET LOCAL SESSION AUTHORIZATION registry_session_runtime;
SELECT registry.request_binding_check(md5('pkg')::uuid,42,'main','');
SET LOCAL SESSION AUTHORIZATION registry_publication_collector;
SELECT registry.decide_binding_check((registry.pending_binding_check()::jsonb->>'id')::uuid,true);
SET LOCAL SESSION AUTHORIZATION registry_session_runtime;
DO $$ BEGIN
  IF registry.bind_repository(md5('pkg')::uuid,42,'main','') IS DISTINCT FROM md5('pkg')::uuid THEN
    RAISE EXCEPTION 'could not restore the original source tuple'; END IF;
END $$;
-- Clear the rebind quarantine through the passkey-signed audited path (#109, #124).
DO $$
DECLARE
  chk uuid;
  q_until timestamp with time zone;
  chal text := repeat('Z', 43);
BEGIN
  SELECT r.binding_check_id, r.quarantine_until INTO chk, q_until FROM registry.package_repositories r WHERE r.package_id=md5('pkg')::uuid;
  PERFORM registry.issue_webauthn_challenge('quarantine-clear', '', chal,
    json_build_object('action','clear-quarantine','bindingCheckId',COALESCE(chk::text,''),'packageId',md5('pkg')::uuid::text,
      'quarantineUntil',to_char(q_until AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"'),'reason','fixture elapsed time','nonce','n3')::text);
  IF registry.clear_repository_quarantine(md5('pkg')::uuid, 'fixture elapsed time', chal, 'YWxpY2Uta2V5LWZpeHR1cmU', repeat('A',50), repeat('A',20), repeat('A',8)) IS NULL THEN
    RAISE EXCEPTION 'could not clear fixture quarantine through signed path';
  END IF;
END $$;
RESET SESSION AUTHORIZATION;
SET LOCAL SESSION AUTHORIZATION registry_scan_worker;
DO $$ BEGIN
  IF registry.approved_release_job() IS NOT NULL THEN
    RAISE EXCEPTION 'restoring the original tuple revived the old approval'; END IF;
END $$;
SELECT pg_temp.require_denied('SELECT registry.publish_approved_release(md5(''1'')::uuid,''MIT'',''Test package'',''[]'',''[]'')');
SET LOCAL SESSION AUTHORIZATION registry_session_runtime;
DO $$
DECLARE fresh uuid := registry.request_release(md5('pkg')::uuid,repeat('a',40),1,1);
BEGIN
  IF NOT EXISTS (SELECT FROM registry.release_intents i JOIN registry.package_repositories r
    ON r.package_id=i.package_id AND r.binding_check_id=i.binding_check_id WHERE i.id=fresh AND i.ordinal=4) THEN
    RAISE EXCEPTION 'fresh release did not pin the current binding after quarantine'; END IF;
END $$;
SELECT pg_temp.require_denied($q$INSERT INTO registry.release_intents(id,package_id,publisher_id,repository_id,commit_sha,epoch,ordinal,requested_at)
  VALUES(gen_random_uuid(),md5('pkg')::uuid,md5('alice')::uuid,42,repeat('a',40),1,9,statement_timestamp())$q$);
ROLLBACK TO final_binding_authority;
RELEASE SAVEPOINT final_binding_authority;
-- With `osprey-extra-security` off, a rebind still records its 24-hour quarantine for the audit trail, but the
-- new source releases at once: no early clear, no wait.
SAVEPOINT quarantine_flag_off;
SET LOCAL SESSION AUTHORIZATION registry_session_runtime;
SELECT registry.request_binding_check(md5('pkg')::uuid,42,'main','replacement');
SET LOCAL SESSION AUTHORIZATION registry_publication_collector;
SELECT registry.decide_binding_check((registry.pending_binding_check()::jsonb->>'id')::uuid,true);
SET LOCAL SESSION AUTHORIZATION registry_session_runtime;
DO $$
DECLARE fresh uuid;
BEGIN
  IF registry.bind_repository(md5('pkg')::uuid,42,'main','replacement') IS DISTINCT FROM md5('pkg')::uuid THEN
    RAISE EXCEPTION 'flag off: the rebind did not apply'; END IF;
  IF NOT EXISTS (SELECT FROM registry.package_repositories r WHERE r.package_id=md5('pkg')::uuid
    AND r.subdirectory='replacement' AND r.quarantine_until > statement_timestamp() + interval '23 hours') THEN
    RAISE EXCEPTION 'flag off: the rebind did not record its quarantine'; END IF;
  fresh := registry.request_release(md5('pkg')::uuid,repeat('a',40),1,9);
  IF fresh IS NULL OR NOT EXISTS (SELECT FROM registry.release_intents i JOIN registry.package_repositories r
    ON r.package_id=i.package_id AND r.binding_check_id=i.binding_check_id WHERE i.id=fresh AND r.subdirectory='replacement') THEN
    RAISE EXCEPTION 'flag off: a rebound package could not release from its new source at once'; END IF;
  IF registry.account_listing()::jsonb @? '$.** ? (@.quarantineUntil != null)' THEN
    RAISE EXCEPTION 'flag off: the console still shows an unenforced quarantine'; END IF;
END $$;
ROLLBACK TO quarantine_flag_off;
RELEASE SAVEPOINT quarantine_flag_off;
-- #193: the scanner stages the version, then the collector's recheck makes it publishable.
SET LOCAL SESSION AUTHORIZATION registry_scan_worker;
DO $$ BEGIN
  IF registry.stage_publication(md5('1')::uuid) IS DISTINCT FROM md5('1')::uuid THEN
    RAISE EXCEPTION 'the approved version could not be staged'; END IF;
END $$;
SET LOCAL SESSION AUTHORIZATION registry_publication_collector;
DO $$
DECLARE ticket uuid := (registry.claim_publication_source_check()::jsonb->>'ticket')::uuid;
BEGIN
  IF registry.verify_publication_source(md5('1')::uuid,ticket,98,88) IS DISTINCT FROM md5('1')::uuid THEN
    RAISE EXCEPTION 'the staged version was not rechecked'; END IF;
END $$;
RESET SESSION AUTHORIZATION;
\if :{?commit_approved_fixture}
  -- Only the disposable upgrade database exposes the approved fixture to peer connections.
  SELECT current_database() = 'upgrade' AS race_database \gset
  \if :race_database
    COMMIT;
    \quit
  \else
    SELECT 1 / 0;
  \endif
\endif
CREATE FUNCTION pg_temp.listing(license text, about text, tags text, flags text, attributions text) RETURNS void LANGUAGE sql AS $$
  INSERT INTO registry.releases(id,organization_id,package_id,epoch,ordinal,digest,publisher_principal_id,publisher_name,
    license_expression,summary,keywords,warnings,notices,state,published_at)
  VALUES(md5('1')::uuid,md5('org')::uuid,md5('pkg')::uuid,1,1,'sha256:'||repeat('1',64),md5('alice')::uuid,'Team',
    license,about,tags,flags,attributions,'eligible',statement_timestamp())
$$;
SET LOCAL SESSION AUTHORIZATION registry_scan_worker;
SELECT pg_temp.require_denied(format('SELECT pg_temp.listing(%L,%L,%L,%L,%L)',
  license,about,tags,flags,notices)) FROM (VALUES
  ('ISC','Test package','[]','[]','[]'),('MIT','Changed','[]','[]','[]'),
  ('MIT','Test package','["changed"]','[]','[]'),('MIT','Test package','[]','["changed"]','[]'),
  ('MIT','Test package','[]','[]','["changed"]')
) altered(license,about,tags,flags,notices);
SAVEPOINT exact_listing;
SELECT pg_temp.listing('MIT','Test package','[]','[]','[]');
ROLLBACK TO exact_listing;
RELEASE SAVEPOINT exact_listing;
RESET SESSION AUTHORIZATION;
SAVEPOINT legacy_listing;
UPDATE registry.review_submissions SET listing_hash=NULL WHERE id=md5('1')::uuid;
SET LOCAL SESSION AUTHORIZATION registry_scan_worker;
DO $$ BEGIN
  IF registry.approved_release_job() IS NOT NULL OR
     registry.publish_approved_release(md5('1')::uuid,'MIT','Test package','[]','[]') IS NOT NULL THEN
    RAISE EXCEPTION 'legacy submission without a commitment was publishable';
  END IF;
END $$;
SELECT pg_temp.require_denied($cmd$SELECT pg_temp.listing('MIT','Test package','[]','[]','[]')$cmd$);
ROLLBACK TO legacy_listing;
RELEASE SAVEPOINT legacy_listing;
CREATE FUNCTION pg_temp.publish(n int, content text) RETURNS void LANGUAGE sql AS $$
  INSERT INTO registry.releases(id,organization_id,package_id,epoch,ordinal,digest,publisher_principal_id,publisher_name,
    license_expression,summary,keywords,warnings,notices,state,published_at)
  VALUES(md5(n::text)::uuid,md5('org')::uuid,md5('pkg')::uuid,1,n,content,md5('alice')::uuid,'Alice',
    'MIT','Test package','[]','[]','[]','eligible',now())
$$;
DO $$ BEGIN
  BEGIN
    PERFORM pg_temp.publish(2,'sha256:'||repeat('2',64));
    RAISE EXCEPTION 'unsigned version entered releases';
  EXCEPTION WHEN foreign_key_violation THEN NULL; END;
  BEGIN
    PERFORM pg_temp.publish(1,'sha256:'||repeat('9',64));
    RAISE EXCEPTION 'substituted digest entered releases';
  EXCEPTION WHEN foreign_key_violation THEN NULL; END;
END $$;
SET LOCAL SESSION AUTHORIZATION registry_catalog_writer;
SELECT registry.refresh_public_catalog();
SET LOCAL SESSION AUTHORIZATION registry_catalog_reader;
DO $$ BEGIN
  IF (SELECT body::jsonb FROM registry.public_catalog) IS DISTINCT FROM '{"packages":[]}'::jsonb
    THEN RAISE EXCEPTION 'catalog exposed an approved version before publication'; END IF;
END $$;
SET LOCAL SESSION AUTHORIZATION registry_scan_worker;
DO $$ BEGIN
  IF registry.publish_approved_release(md5('1')::uuid,'MIT','Test package','[]','[]') IS DISTINCT FROM md5('1')::uuid THEN
    RAISE EXCEPTION 'approved version did not publish'; END IF;
  IF registry.publish_approved_release(md5('1')::uuid,'MIT','Test package','[]','[]') IS DISTINCT FROM md5('1')::uuid THEN
    RAISE EXCEPTION 'exact publication retry refused'; END IF;
  IF EXISTS (SELECT FROM (VALUES
    ('ISC','Test package','[]','[]'),('MIT','Changed','[]','[]'),
    ('MIT','Test package','["changed"]','[]'),('MIT','Test package','[]','["changed"]')
  ) AS altered(license,about,tags,notices)
    WHERE registry.publish_approved_release(md5('1')::uuid,license,about,tags,notices) IS NOT NULL)
    THEN RAISE EXCEPTION 'different discovery data acknowledged as exact publication retry'; END IF;
END $$;
SELECT pg_temp.require_denied('UPDATE registry.public_catalog SET body = ''{"packages":[]}''');
SELECT pg_temp.require_denied('DELETE FROM registry.catalog_dirty WHERE id=1');
RESET SESSION AUTHORIZATION;
SAVEPOINT published_legacy_receipt;
DELETE FROM publication_source_authorities WHERE intent_id=md5('1')::uuid;
SET LOCAL SESSION AUTHORIZATION registry_session_runtime;
DO $$ BEGIN
  IF registry.publication_receipt(md5('1')::uuid)::jsonb->>'status' IS DISTINCT FROM 'approved' THEN
    RAISE EXCEPTION 'an already published version lost its receipt after the migration'; END IF;
END $$;
ROLLBACK TO published_legacy_receipt;
RELEASE SAVEPOINT published_legacy_receipt;
SET LOCAL SESSION AUTHORIZATION registry_catalog_reader;
SELECT pg_temp.require_denied('INSERT INTO registry.catalog_dirty(id) VALUES(1)');
DO $$ BEGIN
  IF registry.public_catalog_timed() IS NOT NULL THEN
    RAISE EXCEPTION 'publication left the previous projection live'; END IF;
END $$;
SET LOCAL SESSION AUTHORIZATION registry_catalog_writer;
SELECT registry.refresh_public_catalog();
SELECT pg_temp.require_denied($denied$UPDATE registry.public_catalog SET body='{"packages":[]}',verified_at=statement_timestamp(),expires_at=statement_timestamp()+interval '1 hour'$denied$);
SET LOCAL SESSION AUTHORIZATION registry_catalog_reader;
DO $$ BEGIN
  IF jsonb_array_length((SELECT body::jsonb FROM registry.public_catalog)->'packages'->0->'releases') IS DISTINCT FROM 1
    THEN RAISE EXCEPTION 'public reader must see only the approved version'; END IF;
END $$;
SET LOCAL SESSION AUTHORIZATION registry_scan_worker;
DO $$ BEGIN
  IF registry.publish_approved_release(md5('1')::uuid,'MIT','Test package','[]','[]') IS DISTINCT FROM md5('1')::uuid THEN
    RAISE EXCEPTION 'publication retry failed after refreshing the catalog'; END IF;
END $$;
SET LOCAL SESSION AUTHORIZATION registry_catalog_reader;
DO $$ BEGIN
  IF registry.public_catalog_timed() IS NULL THEN
    RAISE EXCEPTION 'publication retry unnecessarily invalidated the catalog'; END IF;
END $$;
RESET SESSION AUTHORIZATION;
INSERT INTO browser_sessions(id,cookie_digest,binding_id,principal_id,credential_epoch,token_envelope,started_at,last_used_at)
SELECT gen_random_uuid(),'sha256:'||repeat('d',64),binding_id,principal_id,credential_epoch,'second-envelope',now(),now()
FROM browser_sessions WHERE cookie_digest='sha256:'||repeat('c',64);
SET LOCAL SESSION AUTHORIZATION registry_session_revoker;
SELECT set_config('registry.session_digest','sha256:'||repeat('c',64),true);
DO $$ BEGIN
  IF registry.revoke_browser_session('sha256:'||repeat('d',64)) IS NOT NULL
    OR registry.revoke_browser_session('sha256:'||repeat('c',64)) IS DISTINCT FROM 1
    OR registry.revoke_browser_session('sha256:'||repeat('c',64)) IS NOT NULL
    THEN RAISE EXCEPTION 'logout cookie scope or retry failed'; END IF;
END $$;
SELECT pg_temp.require_denied('SELECT token_envelope FROM browser_sessions');
RESET SESSION AUTHORIZATION;
DO $$ BEGIN
  IF (SELECT count(*) FROM browser_sessions WHERE revoked_at IS NULL AND token_envelope='second-envelope') <> 1
    OR (SELECT count(*) FROM browser_sessions WHERE revoked_at IS NOT NULL AND token_envelope IS NULL) <> 1
    THEN RAISE EXCEPTION 'logout changed a different session'; END IF;
END $$;
GRANT SELECT ON browser_sessions TO registry_session_issuer, registry_session_revoker;
SET LOCAL SESSION AUTHORIZATION registry_session_issuer;
DO $$ BEGIN
  IF EXISTS (SELECT FROM browser_sessions) THEN RAISE EXCEPTION 'issuer RLS exposed a session'; END IF;
END $$;
SET LOCAL SESSION AUTHORIZATION registry_session_revoker;
DO $$ BEGIN
  IF EXISTS (SELECT FROM browser_sessions) THEN RAISE EXCEPTION 'revoker RLS exposed a session'; END IF;
END $$;
ROLLBACK;
