-- [PACKAGE-HOSTED-PUBLISH-CI-IDENTITY] The public catalog omits these reservations.
SAVEPOINT workflow_versions;
DO $$
DECLARE org_id uuid; pkg uuid; wf uuid; n integer;
BEGIN
  org_id := registry.found_organization(md5('alice')::uuid,'versions','Versions');
  pkg := registry.found_package(md5('alice')::uuid,org_id,'library');
  INSERT INTO registry.repository_binding_checks(id,package_id,principal_id,github_account,repository_id,branch,subdirectory,authority_epoch,requested_at,verdict,decided_at,consumed_at)
  VALUES(md5('versions-binding')::uuid,pkg,md5('alice')::uuid,'123',44,'main','library',1,now(),true,now(),now());
  INSERT INTO registry.package_repositories(package_id,repository_id,branch,subdirectory,bound_by,bound_at,binding_check_id)
  VALUES(pkg,44,'main','library',md5('alice')::uuid,now(),md5('versions-binding')::uuid);
  FOR n IN 1..3 LOOP
    wf := md5('versions-workflow-'||n)::uuid;
    INSERT INTO registry.principals VALUES (wf,'workflow','active',1,now());
    INSERT INTO registry.workflow_publishers VALUES (
      md5('versions-grant-'||n)::uuid,pkg,wf,'workflow',44,'example/library',
      '.github/workflows/version-'||n||'.yml','refs/heads/main',NULL,
      md5('alice')::uuid,md5('alice-key')::uuid,repeat('A',50),md5(gen_random_uuid()::text),md5(gen_random_uuid()::text),
      now(),now()+interval '1 day',CASE WHEN n=3 THEN now() ELSE NULL END);
  END LOOP;
  INSERT INTO registry.release_intents(id,package_id,publisher_id,repository_id,commit_sha,epoch,ordinal,requested_at)
  VALUES (gen_random_uuid(),pkg,md5('alice')::uuid,44,repeat('a',40),2,7,now()),
         (gen_random_uuid(),md5('pkg')::uuid,md5('alice')::uuid,42,repeat('f',40),9,9,now());
END $$;
SET LOCAL SESSION AUTHORIZATION registry_session_runtime;
SET LOCAL registry.session_digest = '';
SET LOCAL registry.session_issuer = '';
SET LOCAL registry.session_subject = '';
SET LOCAL registry.session_provider = '';
DO $$
DECLARE receipt jsonb; expected record; intent_id uuid; grant_id uuid; bad text;
  invocation text := 'https://github.com/example/library/actions/runs/7654/attempts/3';
BEGIN
  FOR expected IN SELECT * FROM (VALUES (1,0,0,2,8),(2,0,0,2,9),(2,0,1,3,1),(1,3,2,3,2),(2,0,0,3,3),(1,3,3,3,4),(2,3,1,3,5))
    AS versions(grant_number,requested_epoch,requested_ordinal,epoch,ordinal)
  LOOP
    grant_id := md5('versions-grant-'||expected.grant_number)::uuid;
    receipt := registry.request_workflow_release(grant_id,
      repeat('b',40),expected.requested_epoch,expected.requested_ordinal,invocation)::jsonb;
    intent_id := (receipt->>'intent')::uuid;
    IF receipt->>'package' IS DISTINCT FROM '@versions/library' OR receipt->>'commit' IS DISTINCT FROM repeat('b',40)
      OR (receipt->>'epoch')::bigint IS DISTINCT FROM expected.epoch OR (receipt->>'ordinal')::bigint IS DISTINCT FROM expected.ordinal
      OR registry.workflow_intent_details(intent_id,grant_id)::jsonb->>'workflowInvocation' IS DISTINCT FROM invocation
      OR (SELECT binding_check_id FROM registry.release_intents WHERE id=intent_id) IS DISTINCT FROM md5('versions-binding')::uuid
    THEN RAISE EXCEPTION 'wrong workflow reservation for %: %',expected,receipt; END IF;
  END LOOP;
  IF EXISTS (SELECT FROM registry.release_intents WHERE package_id=md5('pkg')::uuid)
  THEN RAISE EXCEPTION 'workflow accessed unrelated reservations'; END IF;
  IF NOT EXISTS (SELECT FROM pg_locks WHERE pid=pg_backend_pid() AND locktype='advisory' AND granted)
  THEN RAISE EXCEPTION 'workflow allocation did not hold the package lock through the transaction'; END IF;
  IF registry.request_workflow_release(md5('versions-grant-3')::uuid,repeat('c',40),0,0,invocation) IS NOT NULL
  THEN RAISE EXCEPTION 'revoked grant admitted'; END IF;
  FOREACH bad IN ARRAY ARRAY[NULL, 'https://github.com/other/library/actions/runs/7654/attempts/3',
      'https://github.com/example/library/actions/runs/7654/attempts/0'] LOOP
    BEGIN
      PERFORM registry.request_workflow_release(grant_id,repeat('c',40),3,4,bad);
      RAISE EXCEPTION 'incorrect workflow invocation admitted';
    EXCEPTION WHEN insufficient_privilege OR check_violation THEN NULL;
    END;
  END LOOP;
  PERFORM set_config('registry.workflow_grant',grant_id::text,true);
  BEGIN
    UPDATE registry.release_intents SET binding_check_id=NULL,
      authorized_at=statement_timestamp(), sigstore_bundle=repeat('B',100) WHERE id=intent_id;
    RAISE EXCEPTION 'workflow tried to replace its stored binding during authorization';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'release binding identity is immutable' THEN RAISE; END IF;
  END;
  BEGIN
    UPDATE registry.release_intents SET workflow_invocation=replace(invocation,'/attempts/3','/attempts/4'),
      authorized_at=statement_timestamp(), sigstore_bundle=repeat('B',100) WHERE id=intent_id;
    RAISE EXCEPTION 'workflow tried to replace its stored invocation during authorization';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'release workflow identity is immutable' THEN RAISE; END IF;
  END;
END $$;
-- The human may sign the same commit, but cannot receive the workflow's intent or an older epoch's intent.
SET LOCAL registry.workflow_grant = '';
SET LOCAL registry.session_issuer = 'issuer';
SET LOCAL registry.session_provider = '123';
SELECT set_config('registry.session_subject',md5('subject')::uuid::text,true),
       set_config('registry.session_digest','sha256:'||repeat('c',64),true);
DO $$
DECLARE pkg uuid; human uuid; breaking uuid;
BEGIN
  SELECT p.id INTO pkg FROM registry.packages p JOIN registry.organizations o ON o.id=p.organization_id
  WHERE o.handle='versions' AND p.name='library';
  human := registry.request_release(pkg,repeat('b',40),3,1);
  breaking := registry.request_release(pkg,repeat('b',40),4,1);
  IF (SELECT publisher_id FROM registry.release_intents WHERE id=human) IS DISTINCT FROM md5('alice')::uuid
    OR (SELECT epoch||'.'||ordinal FROM registry.release_intents WHERE id=human) IS DISTINCT FROM '3.6'
    OR (SELECT epoch||'.'||ordinal FROM registry.release_intents WHERE id=breaking) IS DISTINCT FROM '4.1'
    OR registry.request_release(pkg,repeat('b',40),4,9) IS DISTINCT FROM breaking
  THEN RAISE EXCEPTION 'the portal resumed an intent from another publisher or epoch'; END IF;
  -- #218: two active grants (the third is revoked) mark the package as releasable from GitHub Actions.
  IF (SELECT e->>'workflowGranted' FROM jsonb_array_elements(registry.account_listing()::jsonb->'packages') e WHERE e->>'key'='@versions/library')
    IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'a granted package must list workflowGranted true'; END IF;
END $$;
-- #218: grant matching reports a quarantine instead of hiding the grant, only while the flag enforces it,
-- and the release-intent row policy still refuses a quarantined grant [PACKAGE-HOSTED-PUBLISH-CI-IDENTITY].
RESET SESSION AUTHORIZATION;
DO $$
DECLARE held timestamptz := date_trunc('second',now())+interval '2 days'; grants jsonb; flag text;
BEGIN
  UPDATE registry.package_repositories SET quarantine_until=held WHERE repository_id=44 AND subdirectory='library';
  FOREACH flag IN ARRAY ARRAY['false','true'] LOOP
    EXECUTE format('CREATE OR REPLACE FUNCTION registry.osprey_extra_security() RETURNS boolean LANGUAGE sql STABLE AS %L','SELECT '||flag);
    grants := registry.match_workflow_grants(44,'versions','library')::jsonb;
    IF jsonb_array_length(grants)<>2 OR EXISTS (SELECT FROM jsonb_array_elements(grants) g WHERE g->>'quarantineUntil' IS DISTINCT FROM
      CASE flag WHEN 'true' THEN to_char(held AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"') ELSE '' END)
    THEN RAISE EXCEPTION 'grant matching misreported the quarantine with the flag %: %',flag,grants; END IF;
  END LOOP;
END $$;
SET LOCAL SESSION AUTHORIZATION registry_session_runtime;
SET LOCAL registry.session_digest = '';
SET LOCAL registry.session_subject = '';
DO $$
BEGIN
  PERFORM registry.request_workflow_release(md5('versions-grant-1')::uuid,repeat('d',40),0,0,
    'https://github.com/example/library/actions/runs/7654/attempts/3');
  RAISE EXCEPTION 'a quarantined grant reserved a release';
EXCEPTION WHEN insufficient_privilege OR check_violation THEN NULL;
END $$;
ROLLBACK TO workflow_versions;
RELEASE SAVEPOINT workflow_versions;
