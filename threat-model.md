# Threat model

Pi-Mobile is a local-first, Pi-compatible LLM client. This document records what it protects, where
trust changes hands, and the threat catalogue that the later milestones must answer for. It is a
security review input, not a claim that any control has passed.

## Status and authority

- **F0 (foundation), provisional.** This file is a worktree change in an uncommitted repository. It
  is not accepted evidence; the F0 packet and open gates live in
  [`docs/acceptance/F0.md`](docs/acceptance/F0.md).
- **Product authority is [`DIRECTOR.md`](DIRECTOR.md).** It defines mission, scope, non-goals and
  the acceptance criteria **C1–C10**, and it defines **no T/I identifiers**. The T/I catalogue below
  is historical input from the plan lineage, not something re-derived from `DIRECTOR.md`.
- **The catalogue is transcribed, never invented.** It comes from
  `.pi/plans/2026-12-10-0507-f0-foundation-pi-contracts.md` step 9 (the T1–T19 table and I1–I14
  mapping; the plan cites lines 98–102, the table itself spans lines 82–102), with
  `.pi/plans/2026-12-09-1400-f0-foundation-pi-contracts.md` lines 52–72 as the earlier form. IDs are
  stable historical names: a new threat gets a new reviewed ID from a plan or authority update, not
  an ad-hoc label here.
- **Planned evidence is not passed evidence.** The "Evidence owner" column names the milestone that
  is expected to produce evidence. F0 has not produced F1–F6 evidence.
- **T17, T18 and T19 are `H2 pending`.** They are residual risks that a human must accept or reject
  individually at gate H2. No waiver exists for unavailable review.

How to read the tables: the **Threat**, **Control** and **Evidence owner** cells reproduce the
catalogue's wording (where the source combines control and owner in one cell, the milestone names are
moved to the owner column without adding a new claim). The **Residual risk** column is the F0
assessment added by this document: what remains after the planned control, stated conservatively.

## Assets

| Asset                                     | Why it matters                                                                                              | Primary protection direction                                                        |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Provider credentials and tokens           | Grant access to the user's paid or personal provider accounts; a leak is direct account compromise          | Session-only or vault-held; opaque `SecretRef` in documents; never plaintext export |
| Workspace, session and memory content     | The user's conversations, prompts, memory notes and titles; often the most personal data in the app         | Local-first encryption at rest; workspace isolation; no silent sharing              |
| Attachments and their metadata            | Images, audio, video and files, plus embedded metadata such as EXIF                                         | Local until explicitly sent; optional metadata stripping; labeled preprocessing     |
| Configuration and consent state           | Provider records, endpoints, LAN consent, model/profile bindings, workspace manifests                       | Explicit consent on the same record; visible destination; closed merge              |
| Encryption keys and vault material        | The mobile OS-keystore data key and the web passphrase-derived key; whoever holds them reads the data       | OS keystore on mobile; per-launch passphrase unlock on web; no plaintext fallback   |
| Exported and imported artifacts           | Workspace bundles, session JSONL, `models.json`, support bundles; these cross the app's encryption boundary | Export scan, preview and consent; bounded parsers; redacted diagnostics             |
| Diagnostics and logs                      | Useful for support but easy to over-collect                                                                 | Redaction, user review, no secret values                                            |
| Device, browser profile and local network | The platform the app runs on and the peers it can reach                                                     | OS-level device security; peer verification; fail-closed transport                  |
| Build inputs and supply chain             | Source, dependencies, lockfile and fixtures that become the product                                         | Exact pins, frozen lockfile, empty lifecycle allowlist, guards and human review     |
| Data integrity and availability           | A silent loss, partial decode or downgrade can destroy or corrupt user data                                 | Forward migrations, fail-closed refusal, no partial results                         |

## Trust boundaries

| Boundary                                     | Where trust changes                                                                     | Threats that cross it |
| -------------------------------------------- | --------------------------------------------------------------------------------------- | --------------------- |
| User ↔ app UI                                | Consent, destination display, memory controls, export choices                           | T1, T4, T6, T16, T18  |
| App ↔ OS keystore / SecureStore (mobile)     | The data key is handed to the OS-backed store                                           | T2, T10, I12          |
| App ↔ WebCrypto / IndexedDB (web)            | The passphrase-derived key lives in page memory; IndexedDB is not an encrypted database | T2, T9, T10, I12      |
| App ↔ provider endpoint (remote or local)    | Prompts, attachments and credentials leave the app                                      | T3, T4, T11, T15      |
| App ↔ LAN peer                               | Clear HTTP is possible only with explicit consent; names can be spoofed or rebound      | T3, T11, I2           |
| Untrusted input ↔ core                       | Pi JSONL, archives, config catalogs and attachments are parsed                          | T5, T9, T14, I6, I7   |
| Model output / prompt context ↔ memory store | Retrieved text can influence what is remembered                                         | T6, I4, I7            |
| Workspace ↔ workspace                        | Isolation between workspaces, and the global-memory opt-in                              | T7, I5                |
| Web page ↔ browser / extension environment   | XSS or an extension can read page memory                                                | T9, T10               |
| App encryption boundary ↔ export destination | A user-chosen export is deliberately plaintext outside the app                          | T16, T18, I13         |
| Repository / build ↔ product                 | Dependencies, fixtures and the index become the shipped artifact                        | T12, I11              |
| Future sync boundary (A1) ↔ second device    | Not present in F0–F6; if approved it adds a device-to-device channel                    | T13                   |

## Threat catalogue (T1–T19)

| ID  | Threat                               | Control                                                                                                                  | Evidence owner                                                                  | Residual risk                                                                                                                                                                                                                                                                 |
| --- | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T1  | Plaintext secrets                    | Reference-only schema, structural checks, redaction and export scanning                                                  | F0 (refs/structural/redaction/scanner tests); F2/F5 (exports); F6 (diagnostics) | Redaction and scanning are best-effort pattern matches, not proof of absence. A secret form outside the reviewed rules can still reach an export or diagnostic; the scan is the last line of defence, not a guarantee.                                                        |
| T2  | Secret persistence                   | Vault custody and raw-store/exit/restart checks                                                                          | F1 (vault); F2 (raw-store/exit/restart checks)                                  | The mobile OS keystore and the web passphrase-derived key are not equivalent. The web key lives in page memory and is exposed to XSS or a browser extension; a compromised OS or device is outside the app's control.                                                         |
| T3  | Downgrade / MITM                     | Endpoint classification, then transport enforcement                                                                      | F0 (classifier); F2 (transport enforcement)                                     | F0 classifies offline only. TLS trust still depends on the platform trust store, and a hostile local network can intercept consented LAN HTTP, which is cleartext by design. Certificate pinning is not claimed.                                                              |
| T4  | Unintended destination               | Origin display and network sentinel, then visible destination and confinement                                            | F0 (origin/sentinel); F2 (visible destination and confinement)                  | The canonical origin is shown, but the app cannot prove who operates the endpoint. A user can still choose the wrong provider. Hidden traffic is prevented in core by being network-free; confinement is F2 work.                                                             |
| T5  | Hostile import                       | Bounded parsers and reviewed fixtures, then archive confinement                                                          | F0 (bounded parsers/fixtures); F5 (archive confinement)                         | Budgets reduce but cannot eliminate parser resource exhaustion. Zip-slip, symlink and archive-bomb tests belong to F5 and do not exist yet. Treating imported content as data must be preserved by every downstream renderer.                                                 |
| T6  | Hidden capture / memory poisoning    | Explicit consent, scopes, data delimiters and incognito zero-write                                                       | F3                                                                              | Prompt-injected model output can still persuade a user to save a poisoned memory; delimiters reduce but do not eliminate prompt injection. No silent capture is a policy, and the F3 controls are not built in F0.                                                            |
| T7  | Workspace leakage                    | Store isolation and retrieval isolation with global opt-in                                                               | F1 (store isolation); F3 (retrieval isolation/global opt-in)                    | Global memory deliberately widens exposure when the user opts in. Cross-workspace isolation is only as strong as the F1 store adapter, which does not exist yet.                                                                                                              |
| T8  | Media / metadata exposure            | Local-until-send, cleanup and labeled preprocessing                                                                      | F4                                                                              | Embedded metadata (for example EXIF) can remain unless stripping is chosen, and raw media leaves the app when the user sends it. The F4 pipeline is not built.                                                                                                                |
| T9  | Web XSS                              | Render and import untrusted content as data                                                                              | F1/F5                                                                           | The web build is convenience-grade: XSS or an extension can read page memory, including the derived key. Sanitisation and CSP belong to F1/F5; no F0 claim is made.                                                                                                           |
| T10 | Lost / shared device                 | Ciphertext and restart checks, Web caveat, app lock                                                                      | F1 (ciphertext/restart and Web caveat); F6 (lock)                               | App lock is optional and is not a substitute for OS device encryption. A lost unlocked device or a hostile browser profile can expose session data, and the Web caveat stands.                                                                                                |
| T11 | LAN spoofing / rebinding / redirects | Syntactic peer flags, then verify-or-deny                                                                                | F0 (peer flags); F2 (verify-or-deny)                                            | F0 only reports `requiresPeerVerification` for names; DNS-rebinding, redirect and connected-peer checks are F2. A user who overrides verification accepts a spoofed peer, and LAN HTTP is cleartext.                                                                          |
| T12 | Dependency / fixture provenance      | Exact pins, lifecycle restrictions, guards and provenance, plus H1 review                                                | F0; H1                                                                          | Pinning and a frozen lockfile reduce supply-chain risk but do not remove upstream compromise. The reviewed fixture exception table is only as good as its human review, and H1 is still pending.                                                                              |
| T13 | Sync compromise                      | No baseline sync; a separate opt-in encrypted exchange would need its own evidence                                       | A1 (separate opt-in)                                                            | No sync exists in F0–F6, so the risk is deferred rather than eliminated. If A1 is approved it must prove passphrase-encrypted two-device exchange; nothing is claimed now.                                                                                                    |
| T14 | Private paths / PII                  | Redaction and provenance, then export and diagnostic disclosure checks                                                   | F0 (redaction/provenance); F5 (export); F6 (diagnostics)                        | Paths and PII can appear in titles, memory, prompts and imports; redaction covers known patterns only. User review before export is required, and no complete-PII guarantee is possible.                                                                                      |
| T15 | Provider retention                   | Visible, explicit send; third-party retention is outside app control                                                     | F2                                                                              | Once data is sent, the provider's retention or training policy is outside the app's control. The app can only make the destination and the send explicit.                                                                                                                     |
| T16 | Export oversharing                   | Export scanning, preview, no secrets and no inline media by default                                                      | F0 (scanner); F5 (preview/no secrets/no inline media by default)                | A user can still export to an untrusted destination or choose a wider option. The scanner is conservative, not a proof, and no inline media by default only reduces accidental disclosure.                                                                                    |
| T17 | Plaintext list metadata              | Raw-store and list tests; only session titles, archive flags and timestamps are plaintext (titles may contain user text) | F1                                                                              | **H2 pending.** Titles are user-derived and can contain sensitive text; keeping them plaintext is what allows listing and archiving without decrypting payloads. H2 must accept or reject that trade-off. Planned F1 evidence is not passed evidence.                         |
| T18 | User-chosen plaintext export         | Preview and consent, bounded materialization outside app encryption                                                      | F5                                                                              | **H2 pending.** An export is deliberately plaintext at the user's chosen destination, so confidentiality then depends on that destination and on user handling. Preview and consent reduce, but cannot prevent, a mistaken share. Planned F5 evidence is not passed evidence. |
| T19 | Search decryption                    | Measured bounded in-memory search, visible limits, no persisted plaintext index                                          | F5                                                                              | **H2 pending.** Search decrypts a bounded amount in memory; a compromised process or crash dump could expose it, and a visible limit may hide matches beyond the bound. No plaintext index is persisted. Planned F5 evidence is not passed evidence.                          |

## Invariant mapping (I1–I14)

Transcribed from the same catalogue source. These are the cross-cutting invariants the threats are
grouped under.

| ID  | Invariant                                                           | Threats  | Milestones  |
| --- | ------------------------------------------------------------------- | -------- | ----------- |
| I1  | Secret-free defaults                                                | T1       | F0/F2/F5/F6 |
| I2  | HTTPS / LAN policy                                                  | T3/T11   | F0/F2       |
| I3  | Visible destination                                                 | T4       | F2          |
| I4  | Explicit memory / incognito                                         | T6       | F3          |
| I5  | Workspace isolation                                                 | T7       | F1/F3       |
| I6  | Confined archives                                                   | T5       | F0/F5       |
| I7  | Untrusted inputs handled as data                                    | T5/T6/T9 | F0/F1/F3/F5 |
| I8  | Redacted, user-reviewed diagnostics                                 | T1/T14   | F0/F6       |
| I9  | Encrypted persisted secrets                                         | T2       | F1/F2       |
| I10 | No hidden traffic                                                   | T4       | F0/F2       |
| I11 | Repository / dependency / fixture hygiene                           | T12      | F0/H1       |
| I12 | Restart-durable key (never session-only)                            | T10      | F1          |
| I13 | Encrypted canonical memory, portable Markdown only at import/export | T18      | F1/F3/F5    |
| I14 | List/archive without payload decryption, bounded content search     | T17/T19  | F1/F5       |

The I12 note from the source catalogue is part of the invariant: distinguish the OS-kept mobile data
key and the web passphrase-derived data key (creation/confirmation, unlock each launch, wrong
passphrase fails closed, explicit destructive reset) from **session-only provider secrets**, which
are never persisted and are cleared on exit.

## Cross-cutting coverage

The entries the plan calls out explicitly are covered by these rows, not by separate claims:

- **LAN / peer:** T11 for spoofing, rebinding and redirects; T3 for downgrade and interception; I2 for
  the HTTPS/LAN policy. F0 classifies and flags; F2 verifies or denies.
- **Downgrade / MITM:** T3. A cleartext consented LAN connection is a deliberate trade-off, not an
  accident, and TLS trust is the platform's.
- **Hidden traffic:** T4 and I10. Core is network-free by construction; every real request must go
  through the future transport boundary and a visible destination.
- **Hostile import:** T5 with I6 (confined archives) and I7 (untrusted input as data). Bounded
  parsers exist in F0; archive confinement is F5.
- **Memory poisoning:** T6 with I4 (explicit memory/incognito) and I7 (delimiters). Only explicit,
  scoped writes are allowed; global memory needs an opt-in.
- **Provenance:** T12 with I11. Exact pins, the frozen lockfile and the reviewed fixture table are
  F0 inputs, and H1 reviews the exact candidate.
- **PII:** T14 with I8. Redaction is best-effort; the user reviews diagnostics and exports.
- **Sync:** T13 and I13. No sync exists in F0–F6; any encrypted exchange is a separate opt-in with
  its own evidence.

## Relationship to C1–C10

`DIRECTOR.md` owns the acceptance criteria and defines no T/I identifiers. The threat catalogue does
not redefine them. `DIRECTOR.md`'s M0 (foundation) milestone names **C7** and **C8** as its
criteria; F0 records only their foundation (contracts, codec and export policy for C7;
endpoint, origin and redaction for C8), never the full criterion. Full C7 belongs to F5, and the
remaining C8 work to F2/F6.

## Gates and maintenance

- **H2** is the per-threat human disposition of **T17/T18/T19**. It is pending; a rejection is
  resolved through the reviewed path and affected checks are rerun before H1.
- **H1** is the exact product-commit candidate review. Contributors and build rows do not stage or
  commit; the parent does.
- **H3** covers the license/notice and hosted-CI decisions.
- No waiver exists for unavailable review. A missing security review is a blocker, not platform debt.
- To change this document: transcribe before reasoning, keep IDs stable, mark planned evidence as
  planned, and never move an H2 item to accepted without the recorded human disposition.
