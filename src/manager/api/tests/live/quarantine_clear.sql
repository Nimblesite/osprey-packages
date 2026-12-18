-- [PACKAGE-HOSTED-PUBLISH-FLOW] Audited passkey-signed early quarantine clear + trigger refusing unsigned owner writes (#109, #124).
SAVEPOINT quarantine_clear_regression;
DO $$
DECLARE
  org uuid;
  pkg uuid;
  q_until timestamp with time zone;
  q_iso text;
  chal_bad text := repeat('Q', 43);
  chal_ok text := repeat('R', 43);
  cleared_id uuid;
  expected_err text := 'quarantine cannot be cleared early without a passkey-signed quarantine_clear_events record';
  chal_err text := 'quarantine clear requires a fresh consumed quarantine-clear passkey challenge over the exact payload';
  reuse_err text := 'a quarantine clear passkey assertion must be its own';
  immut_err text := 'quarantine clear audit records are immutable';
  forged_chal uuid := gen_random_uuid();
  forged_payload text;
  stranger_chal uuid := gen_random_uuid();
  stale_chal uuid := gen_random_uuid();
BEGIN
  org := registry.found_organization(md5('alice')::uuid, 'qclear', 'QClear');
  pkg := registry.found_package(md5('alice')::uuid, org, 'widget');
  q_until := statement_timestamp() + interval '24 hours';
  q_iso := to_char(q_until AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"');
  forged_payload := json_build_object('action', 'clear-quarantine', 'bindingCheckId', '', 'packageId', pkg::text, 'quarantineUntil', q_iso, 'reason', 'forged', 'nonce', 'n0')::text;
  INSERT INTO registry.package_repositories(package_id, repository_id, branch, subdirectory, bound_by, bound_at, quarantine_until)
    VALUES (pkg, 777, 'main', '', md5('alice')::uuid, statement_timestamp(), q_until);

  -- 1. Direct owner-role clear to NULL MUST be refused by trigger.
  BEGIN
    UPDATE registry.package_repositories SET quarantine_until = NULL WHERE package_id = pkg;
    RAISE EXCEPTION 'owner-role quarantine clear to NULL succeeded without signed record';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> expected_err THEN RAISE; END IF;
  END;

  -- 2. Direct owner-role shortening MUST be refused by trigger.
  BEGIN
    UPDATE registry.package_repositories SET quarantine_until = q_until - interval '1 hour' WHERE package_id = pkg;
    RAISE EXCEPTION 'owner-role quarantine shortening succeeded without signed record';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> expected_err THEN RAISE; END IF;
  END;

  -- 2b. Direct owner-role forged audit row (unconsumed challenge) MUST be refused by trigger (#124).
  INSERT INTO registry.webauthn_challenges(id, principal_id, purpose, intent_id, challenge, expires_at, consumed_at, payload)
    VALUES (forged_chal, md5('alice')::uuid, 'quarantine-clear', NULL, repeat('F', 43), statement_timestamp() + interval '5 minutes', NULL, forged_payload);
  BEGIN
    INSERT INTO registry.quarantine_clear_events(id, package_id, binding_check_id, cleared_by, credential_id, challenge_id, authenticator_data, client_data_json, signature, previous_quarantine_until, reason, cleared_at)
      VALUES (gen_random_uuid(), pkg, NULL, md5('alice')::uuid, md5('alice-key')::uuid, forged_chal, repeat('B', 50), repeat('B', 20), repeat('B', 8), q_until, 'forged', statement_timestamp());
    RAISE EXCEPTION 'owner-role forged quarantine_clear_events row succeeded with unconsumed challenge';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> chal_err THEN RAISE; END IF;
  END;

  -- 3. Valid passkey-signed clear via registry_session_runtime.
  PERFORM set_config('registry.session_issuer', 'issuer', true);
  PERFORM set_config('registry.session_subject', md5('subject')::uuid::text, true);
  PERFORM set_config('registry.session_provider', '123', true);
  PERFORM set_config('registry.session_digest', 'sha256:' || repeat('c', 64), true);
  SET LOCAL SESSION AUTHORIZATION registry_session_runtime;

  -- Wrong signed reason is refused and leaves quarantine intact.
  PERFORM registry.issue_webauthn_challenge('quarantine-clear', '', chal_bad,
    json_build_object('action', 'clear-quarantine', 'bindingCheckId', '', 'packageId', pkg::text, 'quarantineUntil', q_iso, 'reason', 'different reason', 'nonce', 'n1')::text);
  cleared_id := registry.clear_repository_quarantine(pkg, 'verified migration', chal_bad, 'YWxpY2Uta2V5LWZpeHR1cmU', repeat('A', 50), repeat('A', 20), repeat('A', 8));
  IF cleared_id IS NOT NULL THEN
    RAISE EXCEPTION 'clear_repository_quarantine accepted mismatched signed reason';
  END IF;

  -- Exact signed payload succeeds, records audit row, and clears quarantine_until.
  PERFORM registry.issue_webauthn_challenge('quarantine-clear', '', chal_ok,
    json_build_object('action', 'clear-quarantine', 'bindingCheckId', '', 'packageId', pkg::text, 'quarantineUntil', q_iso, 'reason', 'verified migration', 'nonce', 'n2')::text);
  cleared_id := registry.clear_repository_quarantine(pkg, 'verified migration', chal_ok, 'YWxpY2Uta2V5LWZpeHR1cmU', repeat('A', 50), repeat('A', 20), repeat('A', 8));
  IF cleared_id IS NULL THEN
    RAISE EXCEPTION 'valid passkey-signed clear_repository_quarantine returned NULL';
  END IF;

  -- Replay of spent challenge is refused.
  IF registry.clear_repository_quarantine(pkg, 'verified migration', chal_ok, 'YWxpY2Uta2V5LWZpeHR1cmU', repeat('A', 50), repeat('A', 20), repeat('A', 8)) IS NOT NULL THEN
    RAISE EXCEPTION 'replayed quarantine-clear challenge succeeded';
  END IF;

  -- Audit row exists and quarantine_until is NULL.
  IF NOT EXISTS (SELECT 1 FROM registry.quarantine_clear_events e WHERE e.id = cleared_id AND e.package_id = pkg AND e.cleared_by = md5('alice')::uuid AND e.reason = 'verified migration' AND e.previous_quarantine_until = q_until) THEN
    RAISE EXCEPTION 'quarantine_clear_events audit row missing or malformed';
  END IF;
  IF EXISTS (SELECT 1 FROM registry.package_repositories r WHERE r.package_id = pkg AND r.quarantine_until IS NOT NULL) THEN
    RAISE EXCEPTION 'quarantine_until was not cleared';
  END IF;

  RESET SESSION AUTHORIZATION;

  -- 4. Copied assertion reuse (same signature or client_data_json) MUST be refused, owner included (#124, #130).
  UPDATE registry.webauthn_challenges SET consumed_at = statement_timestamp() WHERE id = forged_chal;
  BEGIN
    INSERT INTO registry.quarantine_clear_events(id, package_id, binding_check_id, cleared_by, credential_id, challenge_id, authenticator_data, client_data_json, signature, previous_quarantine_until, reason, cleared_at)
      VALUES (gen_random_uuid(), pkg, NULL, md5('alice')::uuid, md5('alice-key')::uuid, forged_chal, repeat('C', 50), repeat('C', 20), repeat('A', 8), q_until, 'forged', statement_timestamp());
    RAISE EXCEPTION 'copied signature in quarantine_clear_events succeeded';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> reuse_err THEN RAISE; END IF;
  END;
  BEGIN
    INSERT INTO registry.quarantine_clear_events(id, package_id, binding_check_id, cleared_by, credential_id, challenge_id, authenticator_data, client_data_json, signature, previous_quarantine_until, reason, cleared_at)
      VALUES (gen_random_uuid(), pkg, NULL, md5('alice')::uuid, md5('alice-key')::uuid, forged_chal, repeat('C', 50), repeat('A', 20), repeat('C', 8), q_until, 'forged', statement_timestamp());
    RAISE EXCEPTION 'copied client_data_json in quarantine_clear_events succeeded';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> reuse_err THEN RAISE; END IF;
  END;

  -- 4b. Owner-role rows need what the session policy needs: a consumed challenge still unexpired at consumption,
  -- cleared by the package's active admin (#124 owner-role parity).
  INSERT INTO registry.principals VALUES (md5('mallory')::uuid, 'human', 'active', 1, now());
  INSERT INTO registry.publisher_credentials VALUES (md5('mallory-key')::uuid, md5('mallory')::uuid, 'bWFsbG9yeS1rZXktZml4dHVyZQ', 'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE' || repeat('M', 86), now(), NULL);
  INSERT INTO registry.webauthn_challenges(id, principal_id, purpose, intent_id, challenge, expires_at, consumed_at, payload)
    VALUES (stranger_chal, md5('mallory')::uuid, 'quarantine-clear', NULL, repeat('S', 43), statement_timestamp() + interval '5 minutes', statement_timestamp(), forged_payload),
           (stale_chal, md5('alice')::uuid, 'quarantine-clear', NULL, repeat('T', 43), statement_timestamp() - interval '1 second', statement_timestamp(), forged_payload);
  BEGIN
    INSERT INTO registry.quarantine_clear_events(id, package_id, binding_check_id, cleared_by, credential_id, challenge_id, authenticator_data, client_data_json, signature, previous_quarantine_until, reason, cleared_at)
      VALUES (gen_random_uuid(), pkg, NULL, md5('mallory')::uuid, md5('mallory-key')::uuid, stranger_chal, repeat('D', 50), repeat('D', 20), repeat('D', 8), q_until, 'forged', statement_timestamp());
    RAISE EXCEPTION 'owner-role quarantine_clear_events row by a non-admin succeeded';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> chal_err THEN RAISE; END IF;
  END;
  BEGIN
    INSERT INTO registry.quarantine_clear_events(id, package_id, binding_check_id, cleared_by, credential_id, challenge_id, authenticator_data, client_data_json, signature, previous_quarantine_until, reason, cleared_at)
      VALUES (gen_random_uuid(), pkg, NULL, md5('alice')::uuid, md5('alice-key')::uuid, stale_chal, repeat('E', 50), repeat('E', 20), repeat('E', 8), q_until, 'forged', statement_timestamp());
    RAISE EXCEPTION 'owner-role quarantine_clear_events row with an expired challenge succeeded';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> chal_err THEN RAISE; END IF;
  END;

  -- 5. Audit rows are append-only: UPDATE and DELETE MUST be refused even for the DB owner (#124).
  BEGIN
    UPDATE registry.quarantine_clear_events SET reason = 'tampered' WHERE id = cleared_id;
    RAISE EXCEPTION 'owner-role UPDATE on quarantine_clear_events succeeded';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> immut_err THEN RAISE; END IF;
  END;
  BEGIN
    DELETE FROM registry.quarantine_clear_events WHERE id = cleared_id;
    RAISE EXCEPTION 'owner-role DELETE on quarantine_clear_events succeeded';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> immut_err THEN RAISE; END IF;
  END;
END $$;
ROLLBACK TO quarantine_clear_regression;
RELEASE SAVEPOINT quarantine_clear_regression;
