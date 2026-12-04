-- [PACKAGE-OWNERSHIP-RLS] Verify installed policies through the real roles on fresh and upgraded data.
\set ON_ERROR_STOP on
BEGIN;
\if :{?seed_identity_fixture}
  CREATE TEMP TABLE identities AS SELECT * FROM (VALUES
    ('exact',     'idp',       'github', '77101',  'active',  'active'),
    ('unrelated', 'idp',       'github', '77102',  'active',  'active'),
    ('issuer',    'other-idp', 'github', '77101',  'active',  'active'),
    ('provider',  'idp',       'gitlab', '77101',  'active',  'active'),
    ('revoked',   'idp',       'github', '77103',  'revoked', 'active'),
    ('suspended', 'idp',       'github', '77104',  'active',  'suspended')
  ) AS i(label,issuer,provider,account,binding_state,principal_state);
  INSERT INTO registry.principals(id,kind,state,credential_epoch,created_at)
  SELECT md5('identity-principal:'||label)::uuid,'human',principal_state,1,statement_timestamp() - interval '1 day'
  FROM identities;
  INSERT INTO registry.auth_bindings(id,principal_id,issuer,provider,provider_subject,auth_subject,state,verified_at)
  SELECT md5('identity-binding:'||label)::uuid,md5('identity-principal:'||label)::uuid,issuer,provider,account,
         md5('identity-subject:'||label)::uuid,binding_state,statement_timestamp() - interval '1 day'
  FROM identities;
\else
  CREATE FUNCTION pg_temp.check_identity() RETURNS void LANGUAGE plpgsql AS $$
  DECLARE r record; bindings uuid[]; principals uuid[];
  BEGIN
    FOR r IN SELECT * FROM (VALUES
      ('idp','exact','77101','exact','exact'),
      ('other-idp','exact','77101',NULL,NULL),
      ('idp','unrelated','77101',NULL,NULL),
      ('idp','exact','77102',NULL,NULL),
      ('idp','provider','77101',NULL,NULL),
      ('idp','revoked','77103',NULL,NULL),
      ('idp','suspended','77104','suspended',NULL),
      ('idp','unrelated','77102','unrelated','unrelated')
    ) AS scope(issuer,subject,account,binding,principal)
    LOOP
      PERFORM set_config('registry.session_issuer',r.issuer,true),
              set_config('registry.session_subject',md5('identity-subject:'||r.subject)::uuid::text,true),
              set_config('registry.session_provider',r.account,true);
      SELECT array_agg(id ORDER BY id) INTO bindings FROM registry.auth_bindings;
      SELECT array_agg(id ORDER BY id) INTO principals FROM registry.principals;
      IF bindings IS DISTINCT FROM (CASE WHEN r.binding IS NOT NULL THEN ARRAY[md5('identity-binding:'||r.binding)::uuid] END)
        OR principals IS DISTINCT FROM (CASE WHEN r.principal IS NOT NULL THEN ARRAY[md5('identity-principal:'||r.principal)::uuid] END)
      THEN RAISE EXCEPTION 'identity scope mismatch as % for issuer %, subject %, account %',current_user,r.issuer,r.subject,r.account;
      END IF;
    END LOOP;
  END $$;
  SET LOCAL SESSION AUTHORIZATION registry_session_issuer;
  DO $$ BEGIN PERFORM pg_temp.check_identity(); END $$;
  SET LOCAL SESSION AUTHORIZATION registry_session_runtime;
  DO $$ BEGIN PERFORM pg_temp.check_identity(); END $$;
  RESET SESSION AUTHORIZATION;
  DELETE FROM registry.auth_bindings WHERE id IN (
    SELECT md5('identity-binding:'||label)::uuid FROM unnest(ARRAY['exact','unrelated','issuer','provider','revoked','suspended']) label
  );
  DELETE FROM registry.principals WHERE id IN (
    SELECT md5('identity-principal:'||label)::uuid FROM unnest(ARRAY['exact','unrelated','issuer','provider','revoked','suspended']) label
  );
\endif
COMMIT;
