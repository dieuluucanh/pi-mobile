# F0 bounded Pi session JSONL codec (Step 5)

Portable, ES-only, I/O-free Pi session v3 codec. It is one grammar authority
and one numeric representability rule shared by decoding and encoding. It does
not implement F5's import/export flow, archive confinement, scanning of opaque
export content or any live provider behavior.

## Version and known shapes

- Header: first physical line, `type: "session"`, `version: 3`, `id`,
  `timestamp`, `cwd`; unknown header fields are retained.
- Known entries: `message`, `model_change`, `thinking_level_change`,
  `compaction`. Each carries `id`, `parentId` (`string | null`) and `timestamp`,
  and the fields observed in the matched Pi 1.8.0 reference session
  (`fixtures/pi/session.jsonl`).
- Every other record kind, including the reference session's `custom`,
  `custom_message`, `usage`, `label`, `context_edit` and `session_info`, is
  retained as an opaque raw line. Unknown fields on known records are retained
  too.

The shapes are grounded in the matched evidence, not claimed as a universal Pi
schema. `models.json`, `settings.json` and the prompt/profile Markdown samples
stay input-only material for F5 (see the mapping table below); the codec never
reads files.

## API

```ts
decodePiSession(text, { budget? }): PiSessionResult<PiSessionDocument>
encodePiSession(document, { budget? }): PiSessionResult<string>
```

`PiSessionDocument` is `{ header, entries }`. Each entry has its own
discriminant: `{ kind: "known", type, value }` or `{ kind: "opaque", raw }`.
`raw` is the exact original line without its terminator.

Decode refuses the whole operation with a typed `PiSessionError` (`code`,
1-based `line`, safe `path`, fixed `detail`, optional sanitized `cause`). It
never returns a partial document and never demotes a malformed header or known
record to an opaque line. `formatPiSessionError` renders only fixed codes,
line, sanitized path and rule IDs.

## Shared grammar and bounds

Every line must be complete valid JSON and is scanned **before** `JSON.parse`
can collapse fields. The same pass runs on decode and encode.

| Refusal                    | Meaning                                                       |
| -------------------------- | ------------------------------------------------------------- |
| `MalformedJson`            | syntax, trailing text, invalid escape, unescaped control char |
| `DuplicateKey`             | duplicate decoded member name, including escaped equivalents  |
| `UnsafeObjectKey`          | own `__proto__`, `constructor`, `prototype` at any depth      |
| `DepthLimitExceeded`       | nesting over `maxDepth` (`64` default)                        |
| `NodeLimitExceeded`        | more than `maxNodes` values on one line (`100000`)            |
| `StringLimitExceeded`      | string > `maxStringLength` or key > `maxKeyLength`            |
| `CollectionLimitExceeded`  | object entries / array length over budget                     |
| `NumberTokenLimitExceeded` | one numeric token over `maxNumericTokenLength`                |
| `LineByteLimitExceeded`    | UTF-8 bytes of one line over `maxLineBytes` (`1 MiB`)         |
| `TotalByteLimitExceeded`   | UTF-8 bytes of the input over `maxTotalBytes` (`8 MiB`)       |
| `EntryLimitExceeded`       | more than `maxEntries` lines (`50000`)                        |
| `EmptyLine` / `EmptyInput` | a blank physical line / an empty input                        |

UTF-8 size is computed without `TextEncoder`/`Buffer`. A lone surrogate
(possible through a `\uD800`-style escape in a decoded key) counts as the
three-byte replacement form. A CRLF `\r` is stripped from its line before the
line-byte check; total bytes still include it.

## Line endings and final newline

- Decode accepts LF or CRLF separators and an optional final newline. Trailing
  CR bytes are part of the terminator: they are stripped before the line-byte
  check even for a lone final CR (a CR half of a CRLF ending) and for repeated
  CR bytes. A CR outside a string is insignificant JSON whitespace, and an
  unescaped CR inside a string is refused by the grammar, so stripping cannot
  change a decoded value. Total bytes still include every CR.
- Intermediate empty lines are refused; the empty segment created by a final
  newline is not a line.
- Encode always emits LF between lines and exactly one final LF. Decoding and
  re-encoding a canonical LF document is byte-identical; a CRLF source becomes
  LF, as documented here. An opaque raw line therefore never ends in CR: decode
  strips the terminator and encode re-runs the same check, refusing a
  caller-supplied raw line that still ends in CR.

## Opaque raw records

A record is opaque when its grammar-only top-level `type` discriminant is not
`session` and not a known entry type. The first bounded grammar pass identifies
that discriminant without materializing the payload. Opaque lines:

- keep every numeric token as source text, with no JavaScript number conversion;
- still get full grammar, duplicate/prohibited-key checks and all byte,
  depth, node, collection and entry limits;
- must be a top-level object with a string `type`;
- may not be a header or a known entry type in an entry position;
- are emitted only after encode re-runs the same checks at the same position.
  Encode also refuses an embedded `\n` or `\r` in an opaque raw line.

## Numeric representability

For materialized numbers (header, known entries and unknown nested fields),
each numeric token's normalized decimal coefficient/exponent is compared with
the canonical finite serialization of the materialized value, without expanding
exponents. `1`, `1.0` and `10e-1` are equivalent; a value-changing round trip
is refused with `UnrepresentableNumber` at a safe path and 1-based line:

- `overflow` (`1e400` → non-finite),
- `underflow` (`1e-400` → zero),
- `unsafe-integer` (integral value outside `Number.isSafeInteger`),
- `negative-zero` (would serialize as `0`),
- `precision` (the materialized value is not exactly the token's decimal value).

`9007199254740993` is the shared boundary probe: as an opaque token its raw line
survives decode/encode unchanged, while the same token in a known entry's field
is refused at that line and safe path. Encode also reports
`UnrepresentableNumber` for negative zero, unsafe integers and non-finite
caller values, with a 1-based line and sanitized path. The own-data boundary
rejects non-finite values before serialization, so they cannot become `null`.

## Encode safety

Caller header/known-entry data is normalized through Step 2's own-data boundary
before any validation or serialization. Accessors are not invoked, callable
properties are refused, exotic prototypes/cycles/forbidden own keys are
refused, and unknown extensions are covered. Serialization is a local writer
over inert null-prototype records and fresh arrays; it never consults an object
prototype, a `toJSON` hook or another codec. The reference entry numbers
(`usage.totalTokens`, `compaction.tokensBefore`, tool argument `token`) survive
a round trip as ordinary safe integers.

An own-data refusal during encode is reported as `OwnDataRefused` at the
1-based line and safe path, with the fixed Step 2 code attached as `cause`
(`DepthLimitExceeded`, `NodeLimitExceeded`, `CollectionLimitExceeded`,
`StringLimitExceeded`, `UnsafeObjectKey`, `AccessorProperty`, `ExoticObject`,
`UnsupportedValue`, `Cycle`). The bounds themselves are the same object used by
decoding, so exact depth/node/string/collection limits agree in both
directions even though the top-level refusal code differs. Non-finite numbers
are reported as `UnrepresentableNumber`.

## F5 sample mapping (input-only, not imported here)

| Sample                           | Portable projection F5 owns        | Codec/row evidence                                                    |
| -------------------------------- | ---------------------------------- | --------------------------------------------------------------------- |
| `fixtures/pi/models.json`        | provider/model catalog records     | JSON input sample; `apiKey` omitted in provenance; no credential read |
| `fixtures/pi/settings.json`      | `defaultTools` settings projection | JSON input sample retained verbatim                                   |
| `fixtures/pi/prompt-system.md`   | workspace system prompt            | plain text; code/backticks omitted                                    |
| `fixtures/pi/profile-agents.md`  | `instructions.agentsMd`            | plain text; code/backticks omitted                                    |
| `fixtures/pi/prompt-template.md` | prompt snippet with Pi frontmatter | plain text with frontmatter retained                                  |

These are version-matched, provider-free samples, not a promise of universal Pi
compatibility. Credential values are never imported. F5 owns the real import and
export scanning of opaque content.

## Fixtures

- `fixtures/pi/session.jsonl` — matched Pi 1.8.0 reference session, header
  version 3, 17 lines. Used for the round-trip and entry-number assertions.
- `fixtures/contracts/session/invalid/unsafe-object-key.jsonl` — valid header
  followed by an unknown record with an own `constructor`, refused at line 2
  `/constructor`.

## Residual risks

- The known-entry schemas are evidence-based and deliberately loose; a valid Pi
  release with additional required fields may surface later (F5 compatibility
  work), while unknown fields and entry kinds remain lossless.
- Known-entry payloads are re-emitted from an inert normalized record. JSON
  object semantics order integer-like member names before other names, so a
  known entry whose unknown extension uses integer-like keys can be re-emitted
  with those members reordered (the values are unchanged). Opaque raw lines are
  byte-preserved because they are never materialized.
- Byte/depth/node/entry bounds are codec-level. Strict UTF-8 file decoding,
  per-file/corpus byte caps and archive confinement belong to the Step 10
  wrapper and F5, not this module.
- A raw opaque line is data, not trusted content. Export scanning and preview
  remain F5 work.
