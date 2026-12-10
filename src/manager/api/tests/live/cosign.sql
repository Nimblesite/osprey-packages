-- [PACKAGE-HOSTED-PUBLISH-CI-COSIGN] An @osprey workflow intent reaches the collector only with a second principal:
-- a different, enrolled human publisher's consumed cosign challenge and passkey assertion. Other organizations'
-- workflow intents need none. Included by review.sql inside its transaction, signed in as alice.
-- The two-person rule runs only while `osprey-extra-security` is on [PACKAGE-HOSTED-PUBLISH-CI-EXTRA-SECURITY]:
-- this file turns it on (rolled back with the savepoint) and checks the shipped off state in `flag_off`.
SAVEPOINT cosign;
RESET SESSION AUTHORIZATION;
CREATE OR REPLACE FUNCTION registry.osprey_extra_security() RETURNS boolean LANGUAGE sql STABLE AS 'SELECT true';
INSERT INTO registry.principals VALUES (md5('bob')::uuid,'human','active',1,now());
CREATE TEMP TABLE cosign_case (handle text PRIMARY KEY, pkg uuid, wf uuid, intent uuid);
DO $$
DECLARE org uuid; pkg uuid; wf uuid; grant_id uuid; handle text; intent uuid;
BEGIN
  FOREACH handle IN ARRAY ARRAY['osprey','cosign-team'] LOOP
    org := registry.found_organization(md5('alice')::uuid,handle,handle);
    pkg := registry.found_package(md5('alice')::uuid,org,'library');
    wf := gen_random_uuid(); grant_id := gen_random_uuid(); intent := gen_random_uuid();
    INSERT INTO registry.principals VALUES (wf,'workflow','active',1,now());
    INSERT INTO registry.package_repositories(package_id,repository_id,branch,subdirectory,bound_by,bound_at)
      VALUES(pkg,42,'main','library',md5('alice')::uuid,now()-interval '1 day');
    INSERT INTO registry.repository_binding_accounts VALUES (pkg,'123');
    INSERT INTO registry.workflow_publishers VALUES(grant_id,pkg,wf,'workflow',42,'example/library',
      '.github/workflows/release.yml','refs/heads/main','prod',md5('alice')::uuid,md5('alice-key')::uuid,
      repeat('A',50),md5(gen_random_uuid()::text),md5(gen_random_uuid()::text),now(),now()+interval '1 day',NULL);
    -- The osprey intent is older, so the collector would take it first if the threshold did not hold it back.
    INSERT INTO registry.release_intents(id,package_id,publisher_id,repository_id,commit_sha,epoch,ordinal,requested_at,authorized_at,workflow_grant_id,workflow_invocation,sigstore_bundle)
      VALUES (intent,pkg,wf,42,repeat('b',40),1,1,now()-CASE WHEN handle='osprey' THEN interval '1 hour' ELSE interval '0' END,now(),grant_id,
        'https://github.com/example/library/actions/runs/7654/attempts/3',repeat('B',100));
    IF handle='cosign-team' THEN
      INSERT INTO registry.release_intents(id,package_id,publisher_id,repository_id,commit_sha,epoch,ordinal,requested_at,authorized_at,workflow_grant_id,sigstore_bundle)
      VALUES (gen_random_uuid(),pkg,wf,42,repeat('c',40),1,2,now()-interval '2 hours',now(),grant_id,repeat('B',100));
    END IF;
    INSERT INTO cosign_case VALUES (handle,pkg,wf,intent);
    IF NOT registry.can_submit_version(wf,pkg) OR NOT registry.can_submit_version(md5('alice')::uuid,pkg) THEN
      RAISE EXCEPTION 'workflow and human publishers both hold publication authority for %',handle; END IF;
  END LOOP;
END $$;
GRANT SELECT ON cosign_case TO registry_session_runtime, registry_publication_collector;
-- Without a roster seat, a publisher of the package still cannot be the second principal.
SET LOCAL SESSION AUTHORIZATION registry_session_runtime;
DO $$ BEGIN
  IF registry.cosign_eligible(md5('alice')::uuid,(SELECT intent FROM cosign_case WHERE handle='osprey'))
    THEN RAISE EXCEPTION 'a publisher without a roster seat may cosign'; END IF;
END $$;
RESET SESSION AUTHORIZATION;
DO $$ BEGIN
  IF registry.appoint_publication_principal('osprey',1,'issuer','123') IS DISTINCT FROM md5('alice')::uuid
    OR registry.appoint_publication_principal('osprey',1,'issuer','123') IS DISTINCT FROM md5('alice')::uuid
    OR registry.appoint_publication_principal('osprey',2,'issuer','999') IS NOT NULL
    OR registry.appoint_publication_principal('nobody-org',1,'issuer','123') IS NOT NULL
    THEN RAISE EXCEPTION 'incorrect roster appointment'; END IF;
  BEGIN
    PERFORM registry.appoint_publication_principal('osprey',4,'issuer','123');
    RAISE EXCEPTION 'a fourth roster slot was accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    PERFORM registry.appoint_publication_principal('osprey',2,'issuer','123');
    RAISE EXCEPTION 'one person took two roster slots';
  EXCEPTION WHEN unique_violation THEN NULL; END;
  IF (SELECT count(*) FROM registry.publication_roster) <> 1 THEN RAISE EXCEPTION 'roster holds more than the one seat'; END IF;
END $$;
SET LOCAL SESSION AUTHORIZATION registry_session_runtime;
SELECT pg_temp.require_denied($q$INSERT INTO registry.publication_roster SELECT id,2,md5('bob')::uuid,now() FROM registry.organizations WHERE handle='osprey'$q$);
-- With the flag off, the seated grantor's @osprey workflow intent reaches the collector with no cosignature and no
-- cosign step; a grant signed by an unseated administrator still holds it back.
SAVEPOINT flag_off;
RESET SESSION AUTHORIZATION;
CREATE OR REPLACE FUNCTION registry.osprey_extra_security() RETURNS boolean LANGUAGE sql STABLE AS 'SELECT false';
SET LOCAL SESSION AUTHORIZATION registry_publication_collector;
DO $$
DECLARE pending jsonb := registry.pending_release_intent()::jsonb;
BEGIN
  IF pending->>'id' IS DISTINCT FROM (SELECT intent::text FROM cosign_case WHERE handle='osprey') OR pending->>'cosignRequired' IS DISTINCT FROM 'false'
    THEN RAISE EXCEPTION 'with osprey-extra-security off, the seated grantor''s @osprey intent was held or still required a cosignature: %',pending; END IF;
END $$;
SET LOCAL SESSION AUTHORIZATION registry_session_runtime;
DO $$ BEGIN
  IF registry.cosign_eligible(md5('alice')::uuid,(SELECT intent FROM cosign_case WHERE handle='osprey'))
    OR registry.release_signing_purpose((SELECT intent FROM cosign_case WHERE handle='osprey')) IS DISTINCT FROM ''
    THEN RAISE EXCEPTION 'with osprey-extra-security off, the console still offers a cosign step'; END IF;
END $$;
RESET SESSION AUTHORIZATION;
ALTER TABLE registry.workflow_publishers DISABLE TRIGGER USER; -- rolled back with the savepoint
UPDATE registry.workflow_publishers SET granted_by=md5('bob')::uuid WHERE package_id=(SELECT pkg FROM cosign_case WHERE handle='osprey');
SET LOCAL SESSION AUTHORIZATION registry_publication_collector;
DO $$ BEGIN
  IF registry.pending_release_intent()::jsonb->>'id' IS NOT DISTINCT FROM (SELECT intent::text FROM cosign_case WHERE handle='osprey')
    THEN RAISE EXCEPTION 'with osprey-extra-security off, a grant from an unseated administrator still reached the collector'; END IF;
END $$;
ROLLBACK TO flag_off;
-- A grant signed by an unseated administrator gives the workflow no standing either.
SAVEPOINT unseated_grantor;
RESET SESSION AUTHORIZATION;
ALTER TABLE registry.workflow_publishers DISABLE TRIGGER USER; -- rolled back with the savepoint
UPDATE registry.workflow_publishers SET granted_by=md5('bob')::uuid WHERE package_id=(SELECT pkg FROM cosign_case WHERE handle='osprey');
SET LOCAL SESSION AUTHORIZATION registry_session_runtime;
DO $$ BEGIN
  IF registry.cosign_eligible(md5('alice')::uuid,(SELECT intent FROM cosign_case WHERE handle='osprey'))
    THEN RAISE EXCEPTION 'a workflow granted by an unseated administrator may be cosigned'; END IF;
END $$;
ROLLBACK TO unseated_grantor;
SET LOCAL SESSION AUTHORIZATION registry_publication_collector;
DO $$
DECLARE pending jsonb := registry.pending_release_intent()::jsonb;
BEGIN
  IF pending->>'id' IS DISTINCT FROM (SELECT intent::text FROM cosign_case WHERE handle='cosign-team')
    OR pending->>'cosignRequired' IS DISTINCT FROM 'false' OR pending->>'environment' IS DISTINCT FROM 'prod'
    OR pending->>'workflowInvocation' IS DISTINCT FROM 'https://github.com/example/library/actions/runs/7654/attempts/3'
    THEN RAISE EXCEPTION 'an uncosigned @osprey workflow intent reached the collector, or another team''s was held'; END IF;
END $$;
SET LOCAL SESSION AUTHORIZATION registry_session_runtime;
DO $$
DECLARE osprey uuid := (SELECT intent FROM cosign_case WHERE handle='osprey'); team uuid := (SELECT intent FROM cosign_case WHERE handle='cosign-team');
  wf uuid := (SELECT wf FROM cosign_case WHERE handle='osprey');
BEGIN
  IF NOT registry.cosign_eligible(md5('alice')::uuid,osprey) OR registry.cosign_eligible(md5('alice')::uuid,team)
    OR registry.cosign_eligible(wf,osprey) OR registry.cosign_eligible(md5('bob')::uuid,osprey)
    OR registry.cosign_eligible(md5('nobody')::uuid,osprey)
    THEN RAISE EXCEPTION 'cosign eligibility admits a workflow, an outsider or another team, or refuses the publisher'; END IF;
  IF registry.release_signing_purpose(osprey) IS DISTINCT FROM 'cosign' OR registry.release_signing_purpose(team) IS DISTINCT FROM ''
    THEN RAISE EXCEPTION 'incorrect signing purpose'; END IF;
  IF registry.release_intent_payload(osprey)::jsonb->>'package' IS DISTINCT FROM '@osprey/library' OR registry.release_intent_payload(team) IS NOT NULL
    THEN RAISE EXCEPTION 'cosigner payload missing, or offered for a team intent'; END IF;
END $$;
SELECT pg_temp.require_denied(format($q$SELECT registry.issue_webauthn_challenge('cosign',%L,repeat('D',43),'{}')$q$,(SELECT intent FROM cosign_case WHERE handle='cosign-team')));
SELECT pg_temp.require_denied(format($q$SELECT registry.issue_webauthn_challenge('release',%L,repeat('D',43),'{}')$q$,(SELECT intent FROM cosign_case WHERE handle='osprey')));
SELECT pg_temp.require_denied(format($q$INSERT INTO registry.intent_cosignatures VALUES (%L,md5('alice')::uuid,md5('alice-key')::uuid,repeat('A',50),repeat('A',20),repeat('A',8),statement_timestamp())$q$,
  (SELECT intent FROM cosign_case WHERE handle='osprey')));
DO $$
DECLARE osprey uuid := (SELECT intent FROM cosign_case WHERE handle='osprey');
BEGIN
  IF registry.issue_webauthn_challenge('cosign',osprey::text,repeat('C',43),'{"intent":"cosign"}') IS NULL THEN RAISE EXCEPTION 'eligible cosigner refused a challenge'; END IF;
  IF registry.authorize_release(osprey,repeat('E',43),'YWxpY2Uta2V5LWZpeHR1cmU',repeat('A',50),repeat('A',20),repeat('A',8)) IS NOT NULL
    THEN RAISE EXCEPTION 'an unissued challenge cosigned'; END IF;
  IF registry.authorize_release(osprey,repeat('C',43),'unknown-credential',repeat('A',50),repeat('A',20),repeat('A',8)) IS NOT NULL
    THEN RAISE EXCEPTION 'an unenrolled credential cosigned'; END IF;
END $$;
DO $$
DECLARE osprey uuid := (SELECT intent FROM cosign_case WHERE handle='osprey');
BEGIN
  IF registry.issue_webauthn_challenge('cosign',osprey::text,repeat('F',43),'{"intent":"cosign"}') IS NULL THEN RAISE EXCEPTION 'cosigner could not retry'; END IF;
  IF registry.authorize_release(osprey,repeat('F',43),'YWxpY2Uta2V5LWZpeHR1cmU',repeat('A',50),repeat('A',20),repeat('A',8)) IS DISTINCT FROM osprey
    THEN RAISE EXCEPTION 'valid cosignature refused'; END IF;
  IF registry.authorize_release(osprey,repeat('F',43),'YWxpY2Uta2V5LWZpeHR1cmU',repeat('A',50),repeat('A',20),repeat('A',8)) IS NOT NULL
    OR registry.cosign_eligible(md5('alice')::uuid,osprey) OR registry.release_signing_purpose(osprey) IS DISTINCT FROM ''
    THEN RAISE EXCEPTION 'a replayed challenge or a second cosignature was admitted'; END IF;
  IF (SELECT principal_id FROM registry.intent_cosignatures WHERE intent_id=osprey) IS DISTINCT FROM md5('alice')::uuid
    THEN RAISE EXCEPTION 'cosignature evidence not visible to the cosigner'; END IF;
END $$;
SET LOCAL SESSION AUTHORIZATION registry_publication_collector;
DO $$
DECLARE pending jsonb := registry.pending_release_intent()::jsonb;
BEGIN
  IF pending->>'id' IS DISTINCT FROM (SELECT intent::text FROM cosign_case WHERE handle='osprey') OR pending->>'cosignRequired' IS DISTINCT FROM 'true'
    OR pending->'cosign'->>'signature' IS DISTINCT FROM repeat('A',8) OR pending->'cosign'->>'challenge' IS DISTINCT FROM repeat('F',43)
    OR pending->'cosign'->>'signed' IS DISTINCT FROM '{"intent":"cosign"}' OR pending->'cosign'->>'publicKey' = ''
    THEN RAISE EXCEPTION 'collector did not receive the cosigned @osprey intent with its evidence: %',pending; END IF;
END $$;
-- Unseating the cosigner, or revoking their key, withdraws the second principal.
SAVEPOINT unseat;
RESET SESSION AUTHORIZATION;
SELECT registry.remove_publication_principal('osprey',1);
SET LOCAL SESSION AUTHORIZATION registry_publication_collector;
DO $$ BEGIN
  IF registry.pending_release_intent()::jsonb->>'id' IS NOT DISTINCT FROM (SELECT intent::text FROM cosign_case WHERE handle='osprey')
    THEN RAISE EXCEPTION 'an unseated cosigner still satisfied the threshold'; END IF;
END $$;
ROLLBACK TO unseat;
RESET SESSION AUTHORIZATION;
UPDATE registry.publisher_credentials SET revoked_at=now() WHERE id=md5('alice-key')::uuid;
SET LOCAL SESSION AUTHORIZATION registry_publication_collector;
DO $$ BEGIN
  IF registry.pending_release_intent()::jsonb->>'id' IS NOT DISTINCT FROM (SELECT intent::text FROM cosign_case WHERE handle='osprey')
    THEN RAISE EXCEPTION 'a revoked cosigner key still satisfied the threshold'; END IF;
END $$;
ROLLBACK TO cosign;
RELEASE SAVEPOINT cosign;
