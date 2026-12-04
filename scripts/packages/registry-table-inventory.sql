-- [PACKAGE-OWNERSHIP-RLS] Deployment verification reads catalog metadata only.
\set QUIET on
SET search_path = pg_catalog;

SELECT json_build_object(
  'name', c.relname,
  'forced', c.relrowsecurity AND c.relforcerowsecurity,
  'policies', COALESCE((
    SELECT jsonb_object_agg(p.polname, jsonb_build_object(
      'roles', ARRAY(SELECT CASE WHEN id = 0 THEN 'public' ELSE pg_catalog.pg_get_userbyid(id)::text END
                     FROM unnest(p.polroles) AS id ORDER BY 1),
      'command', p.polcmd,
      'permissive', p.polpermissive,
      'predicate', CASE WHEN p.polname IN ('session_identity_binding', 'session_identity_principal')
                        THEN pg_catalog.pg_get_expr(p.polqual, c.oid) END
    ))
    FROM pg_catalog.pg_policy AS p WHERE p.polrelid = c.oid
  ), '{}'::jsonb)
)
FROM pg_catalog.pg_class AS c
JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
WHERE n.nspname = 'registry' AND c.relkind IN ('r', 'p')
ORDER BY c.relname;
