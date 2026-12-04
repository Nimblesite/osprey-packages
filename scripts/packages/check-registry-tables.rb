# Compare psql -At output from registry-table-inventory.sql with the reviewed migration.
require "json"
require "yaml"

schema = File.expand_path("../../src/manager/ops/supabase/migrations/schema.yaml", __dir__)
tables = YAML.safe_load_file(schema, aliases: true).fetch("tables")
definitions = tables.select { |table| table.fetch("schema") == "registry" }.to_h { |table| [table.fetch("name"), table] }
expected = definitions.keys
abort "No registry tables declared in the migration" if expected.empty?
live = STDIN.each_line.map { |line| JSON.parse(line) }
names = live.map { |row| row.fetch("name") }
issues = {
  "missing tables" => expected - names,
  "unexpected tables" => names - expected,
  "tables without forced RLS" => live.reject { |row| row.fetch("forced") == true }.map { |row| row.fetch("name") }
}
identity_roles = "current_setting('session_authorization'::text, true) = ANY (ARRAY['registry_session_issuer'::text, 'registry_session_runtime'::text])"
identity = {
  "session_identity_binding" => "((#{identity_roles}) AND (provider = 'github'::text) AND (state = 'active'::text) AND (issuer = current_setting('registry.session_issuer'::text, true)) AND (format('%s'::text, auth_subject) = current_setting('registry.session_subject'::text, true)) AND (provider_subject = current_setting('registry.session_provider'::text, true)))",
  "session_identity_principal" => "((#{identity_roles}) AND (kind = 'human'::text) AND (state = 'active'::text) AND (EXISTS ( SELECT 1 FROM registry.auth_bindings b WHERE (b.principal_id = principals.id))))"
}
commands = { "All" => "*", "Select" => "r", "Insert" => "a", "Update" => "w", "Delete" => "d" }
issues["unexpected policy definitions"] = live.flat_map do |row|
  table = row.fetch("name")
  next [] unless definitions.key?(table)
  declared = definitions.fetch(table).fetch("rowLevelSecurity").fetch("policies", [])
  policies = row.fetch("policies")
  by_name = declared.to_h { |policy| [policy.fetch("name"), policy] }
  (policies.keys | by_name.keys).filter_map do |name|
    spec = by_name[name]
    actual = policies[name]
    if spec && actual
      roles = spec.fetch("roles")
      roles = ["public"] if roles.empty?
      operations = spec.fetch("operations")
      command = operations.length == 1 ? commands.fetch(operations.first) : "*"
      predicate = actual.fetch("predicate")&.split&.join(" ")
      next if actual.values_at("roles", "command", "permissive") == [roles.sort, command, spec.fetch("permissive")] &&
        (!identity.key?(name) || predicate == identity.fetch(name))
    end
    "#{table}.#{name}"
  end
end
issues.delete_if { |_, entries| entries.empty? }
abort issues.map { |reason, entries| "#{reason}: #{entries.sort.join(', ')}" }.join("\n") unless issues.empty?
puts "Verified #{names.length} registry tables with forced RLS and the declared policy inventory"
