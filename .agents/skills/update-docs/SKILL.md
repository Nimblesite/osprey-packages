---
name: update-docs
description: Brings the Osprey package manager's docs, mostly the website docs, in line with the code and the messaging brief. Fixes wrong and stale facts first, runs every documented step, cuts fluff, and structures each page concept → examples → screenshots. Use when the user says "update docs" or "fix the docs", after a feature lands, and from /submit-pr before every push.
---
# Update Docs 📝

🎯 Accuracy first: wrong docs are bugs. Fluff second, style last. 📣 Read [Osprey's messaging brief](https://github.com/Nimblesite/osprey/blob/main/docs/messaging/osprey.md) (this repo has none of its own) first; every word follows it.

**Scope:** the branch's diff (`git diff origin/main...HEAD --stat`): each changed behaviour needs its page. Standalone: everything since the docs last changed. **Mostly** the registry website's docs, guides and For AI pages (`src/manager/web/site/src/docs.osp`, `guides.osp`, `for_ai.osp`) and its homepage; then `README.md`, `src/manager/ops/README.md`, `docs/specs/`.

1. 🔎 **Facts** from the code, never memory:
- **`osprey-pkg` commands, flags and manifest keys:** `osprey-pkg --help` from the released archive and the manifest parser
- **Registry API routes and limits:** the API source; **versions:** `gh release view --json tagName`
   Wrong → fix. Removed → delete. Not shipped → `🚧 not released yet` or remove
2. ✅ **Run every step** exactly as written: every `osprey-pkg` command and publish step works against the released client and the hosted registry. A failing step is a doc bug or a `/fix-bug`
3. 🧱 **Each page:** the concept in 1–3 sentences, then real examples with real output, then screenshots or video where there is UI (descriptive `alt`), then rules
4. ✂️ **Cut** filler ("seamlessly", "robust", "powerful", "leverage", "simply", "comprehensive"), hedges and repetition. Numbers over adjectives
5. 🌐 **Light audit** of changed pages: title and meta description, links, headings, `alt` text. `make ci`'s website checks passes
6. 📋 Commit with explicit paths; report facts fixed, steps run, pages changed
