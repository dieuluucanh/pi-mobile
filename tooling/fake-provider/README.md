# Fake provider server

Deterministic, offline test tooling for the provider transport. It is **not product code** and
nothing under `packages/` or `apps/` may import it.

The server is a plain Node `http` server bound to `127.0.0.1` only. There is no TLS, no remote host,
no outbound request and no real credential: every response is scripted locally.

## Usage

```bash
# Start on an ephemeral port, assert every route and scenario, exit 0.
node tooling/fake-provider/server.mjs --self-test

# Run it for manual probing (default port 8787).
node tooling/fake-provider/server.mjs --serve [--port 8787]
```

A test imports the factory instead of the CLI:

```js
import { createFakeProvider } from '../../tooling/fake-provider/server.mjs';

const fake = createFakeProvider({ appOrigin: 'http://127.0.0.1:4173' });
const baseUrl = await fake.listen(0); // ephemeral loopback port
try {
  // drive the product transport against `${baseUrl}/v1/messages?scenario=ok`
  // then inspect fake.requests (method, path, origin, header names only)
} finally {
  await fake.close();
}
```

`listen` returns `http://127.0.0.1:<port>`; `close` also tears down keep-alive sockets so a test
process exits on its own. `clearRequests()` resets the recorder.

## Protocol paths

| Path                   | Protocol             |
| ---------------------- | -------------------- |
| `/v1/chat/completions` | `openai-completions` |
| `/v1/messages`         | `anthropic-messages` |
| `/v1/responses`        | `openai-responses`   |

Any other path answers `404`. The scenario is selected with `?scenario=<name>` (default `ok`).

## Scenarios

| Scenario                | Behaviour                                                                   |
| ----------------------- | --------------------------------------------------------------------------- |
| `ok`                    | Scripted SSE with reasoning, two text deltas, usage and a terminal frame.   |
| `malformed`             | A valid delta, then an invalid JSON frame, then a trailing valid frame.     |
| `401`                   | JSON error with status `401` (fake authentication error, no credential).    |
| `404`                   | JSON error with status `404`.                                               |
| `slow`                  | The `ok` script with a delay between frames (`slowDelayMs`, default 100).   |
| `oversized`             | One text delta of `oversizedBytes` (default 1 MiB) plus a partial frame.    |
| `redirect`              | `307` to the same origin and path with `?scenario=ok`.                      |
| `cross-origin-redirect` | `307` to `http://127.0.0.1:9/redirect-target` (loopback, different origin). |
| `mid-stream-close`      | One partial frame, then the socket is destroyed.                            |

An unknown scenario answers `400` and lists the accepted names.

## CORS

`Access-Control-Allow-Origin` is set only when the request `Origin` exactly matches `appOrigin`
(default `http://127.0.0.1:4173`, the Web preview origin). `OPTIONS` answers `204` with the allowed
methods and header names. A foreign origin receives no CORS grant.

## Request recording

Every received request, including preflights and refused paths, is recorded as:

```json
{
  "method": "POST",
  "path": "/v1/messages",
  "origin": "http://127.0.0.1:4173",
  "headerNames": ["accept", "authorization", "content-type", "origin", "x-probe-secret"]
}
```

Header **names** are recorded, never their values, and request bodies are never stored. The only
header value kept is `origin`, because the plan records it as its own field. `--self-test` sends a
marker header value and asserts it never appears in the recorder.

## Self-test

`--self-test` binds `127.0.0.1` on an ephemeral port, asserts the route table, each protocol's SSE
shape, CORS, every scenario, the recorder's privacy, then closes the server and exits `0`. A failure
prints `FAIL` and exits `1`. It is offline and takes well under a second.

## Provenance

Authored in this repository for F2 (plan step 22). No provider data, endpoint, credential or user
content was copied into it; all payloads are synthetic.
