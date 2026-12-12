# Pi reference fixture provenance

Status: sanitized worktree candidates for F0 Step 3 (row 3, repair). This row
did not stage, commit or push anything. Acceptance belongs to the parent's H1/H2
gates and is not claimed here.

## Matched Pi release

| Fact          | Evidence                                                                                          |
| ------------- | ------------------------------------------------------------------------------------------------- |
| Product       | `@earendil-works/pi-coding-agent`                                                                 |
| Version       | `1.8.0`                                                                                           |
| Release tag   | `v1.8.0`                                                                                          |
| Tag commit    | `867444aa64f64a5dd69efe74a620530fa5fd37ea`                                                        |
| Published     | `2026-12-03T12:40:45.354Z` (`npm view ... time.1.8.0`)                                            |
| npm shasum    | `510c76f32e26bfffe91f18b82f3dd3c036504b63`                                                        |
| npm integrity | `sha512-0ZsEDc+/Gl/ag6TNpPGecIWfC0DGsaVJonAT/8erGfBbSBwd8y/MQHZ+27uKT6SdWRsNjORQgcOz+dBILLep5g==` |
| License       | MIT, `Copyright (c) 2026 Earendil Inc.` (`LICENSE` at the tag)                                    |
| Repository    | `https://github.com/earendil-works/pi`                                                            |

The release/tag was resolved from published metadata and the source tag's
`packages/coding-agent/package.json` (version `1.8.0`, license MIT). No normal
Pi profile, settings, credential file or session directory was read.

The capture package was installed from the exact published tarball after
verifying the tarball SHA-512 against the registry integrity value above. The
installed package reported `@earendil-works/pi-coding-agent@1.8.0` and MIT.
The source excerpts below were retrieved separately from the v1.8.0 tag and
byte-compared with the same installed package; all compared files matched.

## Source material retained

All source files are from `github.com/earendil-works/pi` at tag `v1.8.0`
(commit `867444aa64f64a5dd69efe74a620530fa5fd37ea`). `blob` is the Git blob
ID reported by the GitHub contents API at that ref; `sha256` is the hash of the
complete source file downloaded from the tag.

| Fixture              | Exact source                                                         | Source blob / SHA-256                                                                                                      | Retained material and derivation                                                                                                                                                                 |
| -------------------- | -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `models.json`        | `packages/coding-agent/docs/models.md` lines 50–62                   | blob `80062e3932c535eb13fe1c8e458d344b58c8f288`; sha256 `bfe85955c9364268098034d3817e62fb932b0524f98b5cc04cf980818b092e27` | Documented Ollama-compatible `models.json` example. Retained verbatim except line 56, a documented dummy credential field, was omitted as credential-bearing. The dummy key value is not copied. |
| `settings.json`      | `packages/coding-agent/docs/settings.md` lines 54–56                 | blob `c9ac1e3c7e97bb0a0417de9f4a75155e4c7aba5f`; sha256 `802cb78dca8f38b39ee6ac98fdf53baaba80ae7226476ae453eba63a54fe1d04` | Documented `settings.json` example (`defaultTools`) retained verbatim. Final LF added.                                                                                                           |
| `prompt-template.md` | `packages/coding-agent/docs/prompt-templates.md` lines 12–16         | blob `3c4950829db8319159cba5697f22ca5e57805419`; sha256 `3ca3033678cd7f762d8bf4fff40e52e6c7fce3e5c6f24716105fa7fcbca60267` | Documented `review.md` prompt-template block retained verbatim. Final LF added.                                                                                                                  |
| `prompt-system.md`   | `packages/coding-agent/examples/sdk/03-custom-prompt.ts` lines 21–22 | blob `ad1fdaa1938e4936c81d2466fcdfacbcb8273ca8`; sha256 `d6db1f36a8e04466d9cbcc24ffb6fe0697858aa6c0e5013d5d90f12798314ef5` | Source string content of the documented `systemPromptOverride` example, without code or backticks. Final LF added.                                                                               |
| `profile-agents.md`  | `packages/coding-agent/examples/sdk/07-context-files.ts` lines 23–28 | blob `c97b488708d3be9b0919f3086c70a4f10746c16e`; sha256 `37bd18a284e961903d646e0cd1abdeda72cd968dbe4f40892e8d345a66916b36` | Source string content of the documented virtual `AGENTS.md` example, without code or backticks. Final LF added.                                                                                  |
| MIT notice           | `LICENSE` (repository root at the tag)                               | blob `84a048b9045e3c033b64f816af23a8cfde001e06`; sha256 `4780a6e9d4b2213784027092b8f305d49059728495fab1ddb93f3c6fb8b283c7` | Full text reproduced under “MIT notice” below.                                                                                                                                                   |

No Pi source code is copied into the fixtures. The retained input-only material
is documentation/example text and JSON from the MIT-licensed Pi repository; the
session is data emitted by Pi from synthetic input written for this capture.

## MIT notice

```text
MIT License

Copyright (c) 2026 Earendil Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Isolation and reproduction

Capture was run on 2026-12-10 on Windows `10.0.26300.10248`, inside WSL2
Ubuntu 26.04.1 LTS (kernel `6.18.33.2-microsoft-standard-WSL2`), as the
unprivileged WSL user. The disposable sandbox lived outside the checkout at
`/var/tmp/pi-fixture-sandbox`.

The producer was launched through Bubblewrap 0.11.1 (not setuid,
`-rwxr-xr-x`) with `--unshare-all --uid 0 --gid 0` so the sandbox root maps
back to host uid/gid 1000 (`0 1000 1` in `/proc/self/uid_map`). The private
root contained only a copied Node 24.22.2 binary and its copied glibc/libstdc++
libraries, `/etc/passwd`, the verified Pi package, Ajv, the capture scripts,
an empty project, writable session/sample/agent directories, a fresh `proc`,
`dev`, `tmp` and `home`, and a fixed hostname. It did not bind `/home`,
`/mnt`, `/run`, `/init`, `/bin`, `/usr/bin` or any host profile tree.

Before the successful capture, the exact preflight completed with **40/40
checks passing** through the same wrapper. The checks included:

- resolved roots: `/home/pi`, `/project`, `/agent`, `/sessions`, `/tmp`;
- user namespace IDs `0 1000 1` for uid and gid;
- `/mnt`, `/mnt/c`, `/mnt/c/Users`, `/home/<host-user>`, `/run`, `/run/WSL`,
  `/init`, `/bin`, `/usr/bin` all `ENOENT`; `/home` contained only `pi`;
- no `/proc/sys/fs/binfmt_misc/WSLInterop` handler;
- mount list had no `/mnt`, `/home/<host-user>`, `/run` or `/init` source/target;
- inherited file descriptors were listed before and after the close-and-exec
  helper; the inherited `/dev/ptmx` descriptor was closed and the post-exec
  descriptor set contained only stdio, anonymous Node runtime descriptors,
  pipes and `/dev/null`, with no host path or pty;
- out-of-namespace execution attempts for
  `/mnt/c/Windows/System32/cmd.exe`, `/init`, `/bin/sh` and `/usr/bin/curl`
  all returned `ENOENT` without executing a host binary;
- only the `lo` interface existed; TCP probes to `192.0.2.1:443`,
  `198.51.100.1:443`, `203.0.113.1:443` and `registry.npmjs.org:443`, DNS,
  Node `fetch` and a child `curl` were denied (`ENETUNREACH`/`EAI_AGAIN`, no
  curl binary); an in-namespace loopback HTTP server returned 200;
- no auth, proxy, `NODE_OPTIONS`, `NODE_PATH`, WSL interop or npm override
  environment variable was present.

The host username in the observed `/home/<host-user>` path is redacted in this
sanitized copy. It was the unprivileged WSL user's home directory, which the
preflight observed as absent inside the boundary; the redaction changes no
result. No other host account, profile path or credential is named here.

Before launching the capture, no normal Pi profile or settings tree was read:
the package version, MIT license and source excerpts came from published npm
metadata and the `v1.8.0` source tag, and the sandbox started from empty
session, sample and agent directories. The `models.json` `localhost:11434` base
URL is the upstream documentation example's loopback placeholder, not a real
host.

The earlier repair attempt used only a mount-mask over one home and a PATH
without `/mnt/c`; that was insufficient evidence. Its raw capture (SHA-256
`c3187518d4bda9aa7a43bb3a99e311d98b811f83276dcfeb319ff6b8d2f03c38`) and
sanitized output are treated as provisional and are not the basis of this
packet. A first private-root preflight also failed three assertions (uid/gid
were mapped as `1000 0 1`, and the binfmt directory was present); the wrapper
was changed to explicit `--uid 0 --gid 0` and the assertion was narrowed to
the absent `WSLInterop` handler. The final 40/40 preflight supersedes those
results. This packet is based only on the recapture after that preflight.

The provider-free producer imported only Pi's `SessionManager` from the
verified package. It did not construct a resource loader, settings manager,
model runtime, extension host or telemetry client, and the sandbox agent
directory stayed empty. No provider is configured in the fixtures and no
request was made. Raw producer output stayed outside the checkout at
`/sessions/raw` (host path `/var/tmp/pi-fixture-sandbox/sessions/raw`) and was
deleted after the sanitized candidate was validated; its SHA-256 is recorded
below. The sandbox tree and raw logs were removed after verification; only
sanitized fixtures remain in the checkout.

## Per-file fixtures

All hashes are SHA-256 over the exact sanitized worktree bytes. The six hashes
were recomputed with `sha256sum` during the row-3 verification pass and matched
the table byte-for-byte. `PROVENANCE.md` is deliberately not self-hashed: it is
the document that records the hashes, so its own digest is taken by the review
process over the finished file. The raw producer capture and the rejected
provisional capture were deleted at capture time, so their recorded SHA-256
values (`7d630343…` and `c3187518…`) are capture-time evidence only and were
not independently recomputed in the row-3 pass. The upstream source blob and
source-file hashes above likewise come from the earlier tag inspection; they
were not re-downloaded in this offline verification pass.

| File                 | Source / format                                                                                   | Observed version                                                                                                                                                                             | Sanitization and omitted data                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | SHA-256                                                            |
| -------------------- | ------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `session.jsonl`      | Producer output from Pi 1.8.0 `SessionManager` in the private boundary. Pi session JSONL.         | Header `type: "session"`, `version: 3`; 17 lines (header + 16 entries); message/model-change/thinking-change/custom/custom-message/usage/label/context-edit/compaction/session-info entries. | Raw 6377 bytes, SHA-256 `7d630343ceae3bd04ae03ac87791e47ee3eb5d895b0a5254277b5fb5745067d0`. Entry IDs remapped to `e00000001`–`e00000016` with parent, label, context-edit and compaction references rewritten consistently; session ID fixed; all timestamps replaced with `2026-12-03T12:00:00.000Z` + 1s steps (message millisecond timestamps aligned); `/project` cwd replaced by `/home/example/sample-workspace`; provider/model names synthetic. No credential field exists in this producer shape. | `3e672be7b225df831982427caa558dcdefbf903ce64b6cdf12e9643cfcceafca` |
| `models.json`        | Pi v1.8.0 `docs/models.md` lines 50–62, documented Ollama-compatible example.                     | `https://pi.dev/schemas/models.schema.json` (JSON Schema draft 2020-12); validated `VALID` with Pi 1.8.0 schema.                                                                             | Line 56 `apiKey` omitted as credential-bearing; all other source lines retained verbatim. No real provider or credential.                                                                                                                                                                                                                                                                                                                                                                                   | `c493a2e6eddd52ea646286ee72d8f0cb2432649ba42fa299225fdc050d8709e1` |
| `settings.json`      | Pi v1.8.0 `docs/settings.md` lines 54–56, documented example.                                     | `https://pi.dev/schemas/settings.schema.json`; validated `VALID` with Pi 1.8.0 schema.                                                                                                       | Source block retained verbatim; final LF added. No private settings, device, tracking or credential fields.                                                                                                                                                                                                                                                                                                                                                                                                 | `c19dead7bb6c59b6494684f3f5ff631e29a1253da3d7001c9f6a463e4ed8d16f` |
| `prompt-system.md`   | Pi v1.8.0 `examples/sdk/03-custom-prompt.ts` lines 21–22, documented system-prompt example.       | Plain Markdown/string content, Pi 1.8.0 example.                                                                                                                                             | Source string content retained exactly; code/backticks omitted; final LF added.                                                                                                                                                                                                                                                                                                                                                                                                                             | `20e8330af2c38d55ea513480a5e58d2086d5294cbddc5268afbd47d62b1b3fa4` |
| `profile-agents.md`  | Pi v1.8.0 `examples/sdk/07-context-files.ts` lines 23–28, documented virtual `AGENTS.md` example. | Plain Markdown, Pi 1.8.0 example.                                                                                                                                                            | Source string content retained exactly; code/backticks omitted; final LF added.                                                                                                                                                                                                                                                                                                                                                                                                                             | `9afd4af7ae37375ae01e326f9514d6a1b1c0062d35085b31b1df92e447726d1b` |
| `prompt-template.md` | Pi v1.8.0 `docs/prompt-templates.md` lines 12–16, documented `review.md` example.                 | Plain Markdown with Pi frontmatter; Pi 1.8.0 example.                                                                                                                                        | Source block retained verbatim; final LF added.                                                                                                                                                                                                                                                                                                                                                                                                                                                             | `30d41dfb02f323c9d060fbcfd436d9e07065f81e0bc46c504c59f28825245131` |

### Formatting exception

`models.json`, `profile-agents.md` and `prompt-template.md` are retained
upstream-verbatim, so `.prettierignore` excludes exactly those three paths with
a comment. Prettier would otherwise compact the `models` array, insert a blank
line after a Markdown heading and rewrite the prompt-template frontmatter
quotes — changing the recorded hashes and contradicting the verbatim claims
above, with no product benefit. `session.jsonl`, `settings.json`,
`prompt-system.md` and this document remain Prettier-checked.

### Row 3 verification pass

On 2026-12-10 the packet was re-verified without re-running the capture:
`sha256sum fixtures/pi/*`, a Node format check (strict UTF-8, final LF, no CR,
session header `type: "session"` / `version: 3`, 17 lines = header + 16 entries,
linear unique-ID chain, all ten entry types, `usage.totalTokens` 1440,
`compaction.tokensBefore` 32768, tool argument `token` 42, JSON parse for the
two JSON files, plain text for the three prompt/profile files), and a decode
with the built `decodePiSession` (`ok=true`, 16 entries). All six recorded
hashes matched. The scanner re-run is described under “Residual-content
review”. This pass did not re-download the Pi package/tag or re-prove egress;
those claims rest on the capture-time evidence recorded above.

Validation evidence for the sanitized candidates was produced with the same
Pi 1.8.0 package: the sanitized session reopens as header version 3 with 16
entries and 5 context messages; `usage.totalTokens` is 1440;
`compaction.tokensBefore` is 32768; the tool argument carries the benign
`token` value 42; no sandbox path, CRLF or missing final newline remains.
`models.json` and `settings.json` both validate against the installed schemas
using Ajv 8.17.1.

## Residual-content review

The Step 2 scanner was freshly built with `pnpm build` and run over the six
fixture files with strict UTF-8 decoding, a 4 MiB per-file cap, the built
`scanExportText({ completeness: 'complete', text })` and
`isCleanScanResult`: zero findings, zero truncation, zero refusals. After this
file was written, the seven-file corpus including `PROVENANCE.md` was scanned
again with the same result. The row-3 verification pass rebuilt the scanner and
re-scanned the complete seven-file corpus with strict UTF-8 decoding and a
4 MiB per-file cap checked on raw bytes before decoding: 7/7 clean, 0 findings,
0 refusals, 0 truncation. There are no intentional
scanner-positive fixtures in this row, so no `fixtures/security/**` exception
applies. Findings would have been reported as rule IDs, offsets and lengths
only, never matched text. The scanner is pattern-based; a clean result is not
proof that no secret exists.

## Attribution and redistribution basis

The retained documentation, example strings and schema-referenced material are
from the MIT-licensed Pi repository at the matched tag; the required MIT
notice is reproduced above. The session is data emitted by Pi from synthetic
input we wrote. No third-party session content, private profile data or
credential material is included. The fixture content is offered for
distribution with this project under the Pi MIT terms for retained material;
the project's own license and notice decision remains a separate human H3
decision.

## F5 reuse

`session.jsonl` is the reference corpus for the bounded Pi JSONL codec and for
F5 import/projection tests: it covers header version 3, system prompt sections
and tool declarations, user/assistant/tool-result messages, model and thinking
changes, custom entries, usage, labels, context edits, compaction and session
metadata. `models.json` and `settings.json` are input-only mappings for Pi
provider/model and settings import; F5 must drop credential values with
count-only warnings rather than copying them. The prompt files are input-only
mappings for system prompt, project/profile instructions and prompt snippets.
Unknown Pi lines and fields remain untrusted and must be scanned on export by
F5.

The reusable procedure is: resolve the exact Pi release/tag/commit and verify
the npm tarball before installing it; retrieve input-only samples from the same
tag and record path, line range and blob; launch only under the disposable
private-root, private-filesystem, allowlisted-environment, closed-fd,
user/mount/pid/net-namespace boundary above and prove it with its exact
preflight first; use a provider-free synthetic producer and keep raw captures
outside the checkout; apply deterministic ID, timestamp and path
sanitization while preserving relationships; derive input-only fixtures only
by documented omission/extraction and record each source range; validate the
sanitized candidates with the same matched package and schemas; run the Step 2
scanner over the complete fixture corpus with no exceptions; and record
per-file source, blob, transforms, omitted credential fields, hashes and
redistribution basis here.
