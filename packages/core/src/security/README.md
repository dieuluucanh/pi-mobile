# Core security policy (F0 Step 2)

Portable, ES-only, I/O-free building blocks for bounded data and secret policy.
Nothing here reads files, opens sockets, parses URLs, decrypts, or owns a vault.

| Module           | Public surface                                                       |
| ---------------- | -------------------------------------------------------------------- |
| `budget.ts`      | `SecurityBudget`, `DEFAULT_SECURITY_BUDGET`, `resolveSecurityBudget` |
| `paths.ts`       | `SafePath`, masked/sanitized diagnostic paths                        |
| `diagnostics.ts` | Stable `SecurityIssueCode`/`SecurityRuleId`, bounded formatting      |
| `own-data.ts`    | `normalizeOwnData` — fresh inert JSON-shaped values                  |
| `secret-ref.ts`  | Strict branded `SecretRef`, `isSecretRef`, `parseSecretRef`          |
| `credentials.ts` | `checkProviderCredentials` — structural provider credential policy   |
| `linear-scan.ts` | Bounded linear PEM, URL-userinfo and quoted JSON value matchers      |
| `redaction.ts`   | `redactText` — bounded diagnostic redaction                          |
| `export-scan.ts` | `scanExportText` — fail-closed complete-text export scanning         |

## Ownership boundaries

- **Step 4 (contracts/config):** normalizes every incoming document/layer/catalog
  with `normalizeOwnData` before version dispatch, upgrade or schema validation,
  passes its schema-location tree as `knownPaths`, declares `SecretRef`
  reference slots and classifies each effective provider. Provider/catalog
  `baseUrl` userinfo is Step 4's check and must use Step 6's shared authority
  reader. That one reader already exists at
  `packages/core/src/contracts/authority.ts` (`readProviderAuthority`): it
  refuses literal userinfo on the raw authority before WHATWG can erase an empty
  or percent-encoded `@`, returns typed `ProviderUrlUserinfo` at the caller
  path (for example `/baseUrl` or `/providers/<index>/baseUrl`) without
  reflecting the URL, and Step 4's provider validation calls it there. Step 6
  must import the same function instead of re-deriving authority. This module
  only bans credentials at documented header/option/field surfaces; it does not
  parse URLs and never decides endpoint policy.
- **Step 5 (Pi JSONL codec):** normalizes caller-supplied headers/known entries
  with `normalizeOwnData` before serialization. F5 owns scanning opaque
  import/export content.
- **Step 10 (repo/fixture wrapper):** owns file I/O, raw-byte budgets (4 MiB per
  file, 32 MiB per corpus), strict fatal UTF-8 decoding and complete-read
  verification. It must refuse before passing a prefix in. It calls
  `scanExportText` only with complete text and must treat any refusal as not
  clean. Deliberately scanner-positive fixtures live only under
  `fixtures/security/**`.
- **F2/F5:** call the scanner before default exports. **F6:** reuses redaction.
- **F1:** owns vault ownership checks. `SecretRef` shape validation is not proof
  that the app issued or still owns a reference.

## Budgets

| Budget                     | Default   | Applies to                                 |
| -------------------------- | --------- | ------------------------------------------ |
| `maxDepth`                 | 32        | nesting depth; root is depth 0             |
| `maxNodes`                 | 100 000   | every visited value, including scalars     |
| `maxObjectEntries`         | 4 096     | own string keys on one record              |
| `maxArrayLength`           | 65 536    | one array                                  |
| `maxStringLength`          | 1 048 576 | one string (UTF-16 code units)             |
| `maxKeyLength`             | 256       | one own object key (UTF-16 code units)     |
| `maxPathSegments`          | 64        | one diagnostic path                        |
| `maxDiagnosticLength`      | 512       | one rendered diagnostic                    |
| `maxIssues`                | 32        | one structural credential check            |
| `maxRedactionInputLength`  | 65 536    | diagnostic text input                      |
| `maxRedactionOutputLength` | 8 192     | redacted diagnostic text                   |
| `maxScanTextLength`        | 8 388 608 | complete text passed to the export scanner |
| `maxScanFindings`          | 256       | findings reported by one scan              |

Overrides must be non-negative safe integers. Budgets are applied before
unbounded work; a budget breach is a typed diagnostic, never a partial
normalized value.

## Own-data normalization

`normalizeOwnData` returns fresh ordinary arrays and null-prototype records
built only from own data descriptors. It refuses, without invoking user code:

- accessors (`get`/`set`) at any depth;
- own `__proto__`, `constructor` or `prototype` at any depth, including fields a
  caller would ignore;
- cycles, custom prototypes, subclass/cross-realm arrays, symbol keys, sparse
  arrays, extra array keys and a non-data/non-numeric own `length`;
- non-finite numbers, `undefined`, functions, symbols and bigints;
- depth, node, collection, key-length and string budget breaches.

`knownPaths` is a trusted schema-location tree, not a flat name set. `true`
marks a known leaf; nested objects declare deeper locations; the `*` key
declares the schema for every array element. A location is known only when the
whole ancestor chain is declared, so a familiar key under an unknown ancestor
or an undeclared descendant stays masked as `*`. Array indices are structural
and retained. Fixed prohibited-key endpoints (`__proto__`, `constructor`,
`prototype`) are named even when the schema does not declare them.

Residual: inputs are treated as serialized data. Reflection uses own descriptors
but is not a promise about the safety of live Proxy traps. Callers must not feed
live objects they cannot trust to be inert. Own-key enumeration itself must
allocate the key list before the collection bound is checked; a hostile object
with an enormous own-key set is refused after enumeration, not scanned lazily.

## Secret references

`SecretRef` is exactly `sref_` plus 16–64 characters from `[A-Za-z0-9_-]`
(21–69 characters total). It is a branded string, not a credential, URI or
extensible record. An object such as `{ id: 'sref_…' }` is refused. This is
shape validation only; the vault must still confirm issuance/ownership.

## Structural credential policy

`checkProviderCredentials` inspects only documented surfaces of one normalized
provider: `headers`, `options`, provider-root credential fields and explicitly
configured nested records (`credentials` by default). Credential names are
matched exactly after lowercasing; `maxTokens`, `totalTokens`, tool arguments,
memory prose and `extensions` are not interpreted as credential structures.

A credential-bearing key may hold a value only if its lowercase provider-relative
slot is declared (`headers.authorization`, `options.apikey`, `apikey`,
`credentials.apikey`, …). A literal value in a declared slot is
`LiteralCredential`; a SecretRef lookalike in an undeclared slot is
`UndeclaredReferenceSlot`; a valid sibling reference never exempts another
credential. Provider `baseUrl` userinfo is Step 4/Step 6's job, not this check.

Surfaces and values are read through own data descriptors; an accessor is a
`CredentialSurfaceInvalid` issue and is never invoked. The provider record and
any inspected surface that exceeds `maxObjectEntries` own keys is refused with
`CredentialSurfaceInvalid` (`object-entries`) instead of scanning an unbounded
key list. A result is `ok` only
when there are no issues and `truncated` is false. With `maxIssues: 0`, a
credential-bearing key therefore yields `ok: false`, no issues and
`truncated: true`; exactly filling the issue budget does not set `truncated`.

## Redaction vs export scanning

`redactText` shapes diagnostics: credential headers and options (including
JSON/JS-quoted keys with short fake values), bearer tokens, private-key PEM,
URL userinfo, JWTs, known token prefixes and `api_key=`-style assignments are
replaced with fixed markers. Quoted credential keys are compared after
decoding bounded JSON/JS escapes, so an escaped spelling of a credential key
(`"Authoriz\u0061tion"`, `"api\x4bey"`) cannot smuggle a value past redaction or
the scanner. A truncated or unsupported escape is not guessed at; it is treated
as an unrecognized key, and a valid JSON payload cannot contain an invalid
escape. Quoted credential values use the same bounded,
escape-aware value-span finder as the scanner, so escaped quotes and
backslashes are covered completely; an unclosed or composite value is
suppressed to the end rather than echoing a partial credential. URL userinfo
covers the full authority and the last `@`, including multi-`@` and long
ordinary HTTP(S) userinfo. Private-key PEM and URL userinfo use bounded linear
helpers. Input over `maxRedactionInputLength` yields only `[TRUNCATED_INPUT]`;
a shortened result ends in `[TRUNCATED]`. Redaction is best-effort and is not
proof of absence.

`scanExportText` decides whether a complete export payload may leave the app.
Only `completeness: 'complete'` with in-budget text is scanned. The envelope
must be an ordinary plain object or a null-prototype record and is read through
own data descriptors: null, primitives, arrays, class instances, exotic
prototypes, inherited-only fields, accessor fields and unknown runtime
completeness values are typed refusals and no accessor is invoked. `incomplete`,
`unsupported`, `unreadable` and over-budget inputs are also typed refusals.
Findings carry a fixed rule ID, offset and length — never matched text.
JSON/JS-quoted credential assignments use the shared escape-aware value-span
finder and are reported as `scan.credential-json`. `isCleanScanResult` is the
only cleanliness test: a refusal, any finding or a truncated finding set is not
clean. With `maxScanFindings: 0` a finding yields `truncated: true` and no
findings; exactly filling the finding budget does not set `truncated`. The scan
is conservative, not proof that no secret exists; F5 still owns export preview
and consent.

Residual: the scanner is pattern-based. It does not understand encrypted
payloads, unknown encodings, arbitrary binary or novel credential formats. The
quoted-value finder is not a JSON decoder: it recognizes documented credential
keys and a bounded value span, treats unclosed/composite values conservatively,
and is not proof of absence. Escapes are decoded only for the key comparison
(JSON/JS `\uNNNN`, `\xNN`, `\'` and the simple escapes); other escape forms and
invalid/truncated escapes are not guessed at. The Step 10 wrapper must refuse unsupported inputs
rather than scan a decoded/partial prefix. PEM labels longer than 64 characters
are outside the bounded matcher; URL userinfo has no separate length cap and is
bounded only by the caller's complete-text budget.

## Rule IDs

`own-data.unsafe-key`, `own-data.accessor`, `own-data.exotic`, `own-data.cycle`,
`own-data.budget.depth`, `own-data.budget.nodes`, `own-data.budget.collection`,
`own-data.budget.string`, `own-data.unsupported-value`, `secret-ref.invalid`,
`credential.literal`, `credential.undeclared-slot`,
`credential.surface-invalid`, `scan.credential-json` and the other `scan.*`
finding rules, plus `scan.input` for refusals.
