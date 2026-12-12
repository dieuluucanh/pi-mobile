# Intentional scanner-positive fixtures

Every file in this directory is deliberately recognized by the F0 export
scanner (`packages/core/src/security/export-scan.ts`). It is the only place in
the repository where scanner-positive payloads may live. All values are
obviously fake, small and secret-free; they exist so Step 10's
`check:fixtures`/`--verify-index` wrapper can carry reviewed exact
path/rule/hash exceptions instead of exempting a basename or a whole corpus.

| File                    | Intended finding rule(s)                      | Notes                                                    |
| ----------------------- | --------------------------------------------- | -------------------------------------------------------- |
| `credential-header.txt` | `scan.credential-header`, `scan.bearer-token` | Fake header + fake bearer value in plain text.           |
| `credential-json.json`  | `scan.credential-json`                        | Fake quoted credential field; `totalTokens` stays clean. |
| `private-key.txt`       | `scan.pem-private-key`                        | Fake PEM block, fake body, no key material.              |
| `url-userinfo.txt`      | `scan.url-userinfo`                           | Fake userinfo on a reserved `.test` host.                |
| `known-token.txt`       | `scan.known-token-prefix`                     | Fake provider-style prefix, not a real token.            |
| `jwt.txt`               | `scan.jwt`                                    | Fake three-segment token, fake signature.                |
| `key-value.txt`         | `scan.key-value-credential`                   | Fake assignment-style credential value.                  |
| `escaped-key.json`      | `scan.credential-json`                        | Fake credential key written with a JSON escape.          |

## Rules for this directory

- A file here is authorized only for the exact path/rule/hash recorded in the
  reviewed Step 10 exception table. A changed hash, a new finding or a missing
  expected finding fails the check; nothing here is exempt by extension or
  basename.
- Do not add real credentials, real user content or large payloads. Keep each
  file small, UTF-8, LF-terminated.
- A finding rule that is not listed for a file is an unexpected finding. Add a
  file only together with its reviewed exception entry.
- This README intentionally contains no credential-shaped text, so the scanner
  reports no findings for it.
