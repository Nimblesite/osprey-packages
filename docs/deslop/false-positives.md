# deslop false positives 🔎

Clusters the duplication gate (`scripts/deslop.sh`, `.deslop.toml`) counts that are not real duplication: merging them would add indirection without removing a repeated idea. Each entry is filed upstream on [Nimblesite/deslop](https://github.com/Nimblesite/deslop/issues) so the engine stops counting it.

| Cluster | Occurrences | Why it is not duplication |
| --- | --- | --- |
| `#1`/`#2` consecutive field reads | `let a = JsonRead::textOf(doc, "x")` pairs in hosted_ownership, hosted_publishers, jwt, workflow_routes, scan_job, publish, console_pages, console_workflows | Two adjacent reads of different members of different documents; only the reader name repeats |
| `@demo/maths` 1.1 vs 1.2 | `src/manager/cli/e2e/sample-registry/@demo/maths/{1.1,1.2}/src/maths.osp` | Two published versions of one sample package; tests pin both trees' digests, so they must stay byte-for-byte separate files |
| `Walk` record + `tag` helper | `core/src/mp4.osp`, `core/src/png.osp` | Different container formats (boxes vs chunks) with different walk state; the shape is the parser idiom, not shared logic |
| Suite registration lists | `json_tests.osp`, `toml_tests.osp` `run()` | Lists of distinct `Fixtures::case(name, fn)` registrations |
