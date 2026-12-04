-- [PACKAGE-HOSTED-PUBLISH-CI-COSIGN] An @osprey workflow intent reaches the collector only with a second principal:
-- a different, enrolled human publisher's consumed cosign challenge and passkey assertion. Other organizations'
-- workflow intents need none. Included by review.sql inside its transaction, signed in as alice.
SAVEPOINT cosign;
RESET SESSION AUTHORIZATION;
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
      VALUES(pkg,42,'main','library',md5('alice')::uuid,now());
    INSERT INTO registry.repository_binding_accounts VALUES (pkg,'123');
    INSERT INTO registry.workflow_publishers VALUES(grant_id,pkg,wf,'workflow',42,'example/library',
      '.github/workflows/release.yml','refs/heads/main',NULL,md5('alice')::uuid,md5('alice-key')::uuid,
      repeat('A',50),repeat('A',20),repeat('A',8),now(),now()+interval '1 day',NULL);
    -- The osprey intent is older, so the collector would take it first if the threshold did not hold it back.
    INSERT INTO registry.release_intents(id,package_id,publisher_id,repository_id,commit_sha,epoch,ordinal,requested_at,authorized_at,workflow_grant_id,sigstore_bundle)
      VALUES (intent,pkg,wf,42,repeat('b',40),1,1,now()-CASE WHEN handle='osprey' THEN interval '1 hour' ELSE interval '0' END,now(),grant_id,repeat('B',100));
    INSERT INTO cosign_case VALUES (handle,pkg,wf,intent);
    IF NOT registry.can_submit_version(wf,pkg) OR NOT registry.can_submit_version(md5('alice')::uuid,pkg) THEN
      RAISE EXCEPTION 'workflow and human publishers both hold publication authority for %',handle; END IF;
  END LOOP;
END $$;
GRANT SELECT ON cosign_case TO registry_session_runtime, registry_publication_collector;
SET LOCAL SESSION AUTHORIZATION registry_publication_collector;
DO $$ BEGIN
  IF registry.pending_release_intent()::jsonb->>'id' IS DISTINCT FROM (SELECT intent::text FROM cosign_case WHERE handle='cosign-team')
    OR registry.pending_release_intent()::jsonb->>'cosignRequired' IS DISTINCT FROM 'false'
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
-- Revoking the cosigner's key withdraws the second principal.
RESET SESSION AUTHORIZATION;
UPDATE registry.publisher_credentials SET revoked_at=now() WHERE id=md5('alice-key')::uuid;
SET LOCAL SESSION AUTHORIZATION registry_publication_collector;
DO $$ BEGIN
  IF registry.pending_release_intent()::jsonb->>'id' IS NOT DISTINCT FROM (SELECT intent::text FROM cosign_case WHERE handle='osprey')
    THEN RAISE EXCEPTION 'a revoked cosigner key still satisfied the threshold'; END IF;
END $$;
ROLLBACK TO cosign;
RELEASE SAVEPOINT cosign;
