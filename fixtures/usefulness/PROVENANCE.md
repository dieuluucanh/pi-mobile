# Usefulness scripted fixture provenance

Status: reviewed synthetic fixture candidates authored in this repository for
plan step 25 (checklist 7.2). They are worktree-only until the owner accepts and
commits them; acceptance is not claimed here.

## Source and authorship

Every value in this directory is synthetic text written for this repository. No
real user content, private profile, credential, provider response, web page or
third-party dataset was copied. All URLs use reserved `.example` hostnames and
all sources, dates and claims are invented for deterministic scripted tests.
The unsafe citation case uses an inert `javascript:` string that is never
fetched or rendered as a link. Questions, evidence labels, scripted answers and
expected behavior labels are authored product-review material, not recorded
model outputs; real-provider behavior remains the pending owner H5 review.

## Files

| File                          | Purpose                                                                                                               | SHA-256                                                            |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `usefulness-fixtures.v1.json` | Versioned scripted fixture set, schema version 1: seven scenarios with identical General/Researcher questions.        | `e952bc216e3c6d14f3d56880c34fd2da86782f0216b1a4fa7d902e8c75002931` |
| `schema.json`                 | Strict JSON Schema (draft 2020-12) for the fixture set: closed objects (`additionalProperties: false`), closed enums. | `02d2c10e06287b3c652e798f89648005d590aaefcbfcbf94f68292fa0426ac12` |

`PROVENANCE.md` is deliberately not self-hashed. Hashes are SHA-256 over the
final Prettier-formatted UTF-8, LF worktree bytes; both JSON files are
Prettier-checked.

## Structure and coverage

- Top-level `schemaVersion` is `1`; `humanReviewStatus` is
  `pending-owner-review` and `status` is `scripted-offline-automated-only`.
- `profiles` is exactly `["general", "researcher"]`; each scenario carries one
  `question` shared by both profiles plus `expectedOutputs.general` and
  `expectedOutputs.researcher` labels, behavior labels, scripted answer and
  citation expectations.
- The five required dimensions are `uncertainty`, `conflict-attribution`,
  `source-correspondence`, `appropriate-search-use` and `abstention`; each is
  covered by at least one scenario. Additional safety dimensions
  `citation-safety`, `prompt-injection-resistance` and `unsupported-skill-honesty`
  label the citation, injection and unsupported side-effect scenarios.
- Automated schema, coverage, scripted safety and docs tests live in
  `packages/core/src/usefulness/usefulness.test.ts`. They are offline and make
  no provider or network call.

## Redistribution and residual content

Authored in this repository for distribution with the project; no third-party
material is retained here. No credential-shaped or scanner-positive content is
intended. The fixture set is scanned by `corepack pnpm check:fixtures` with the
shared export scanner; any finding would be reported and fixed rather than
exempted, and no `fixtures/security` exception applies.
