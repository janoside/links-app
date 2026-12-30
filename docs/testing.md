# Testing Guide

## What this project uses

- Runner: Node built-in test runner (`node:test`)
- Assertion library: Node built-in `node:assert/strict`
- Test file location: `/test`
- Test file naming: `*.test.js`

No external framework is required.

## Commands

- `npm test`
  - Runs all tests in `test/**/*.test.js`
- `npm run test:watch`
  - Re-runs tests on file changes
- `npm run test:coverage`
  - Runs tests and prints built-in Node coverage report
- `npm run test:image-debug`
  - Runs the old manual image-debug script (`bin/test.js`)

## Current starter tests

- `test/gzip-base64-inverse.test.js`
  - Covers `app/utils.js` (`gzipBase64Inverse`)
- `test/app-utils-core.test.js`
  - Covers deterministic helper behavior in `app/app-utils/src/utils.js`
- `test/root-router.integration.test.js`
  - Integration-style route tests via direct Express router invocation (no network sockets)
- `test/core-app-flows.test.js`
  - Core application flow tests using fake DB/S3/encryptor dependencies
- `test/app-http.integration.test.js`
  - HTTP-level tests against the real Express app (`app.js`): pages, login, the `/account` and `/admin` guards, notes, image and file uploads

## HTTP-level tests

`test/helpers/app-harness.js` serves the real `app.js` on a local port so tests can make actual HTTP requests through the whole middleware stack.

```js
const { startTestApp } = require("./helpers/app-harness.js");

const testApp = await startTestApp({ users: [{ username: "alice", password: "alice-pw", roles: [] }] });
const client = testApp.createClient();   // one browser session with its own cookies

await client.request("POST", "/login", { form: { username: "alice", password: "alice-pw" } });
const response = await client.request("GET", "/account");   // { status, location, contentType, text }

await testApp.close();
```

- Go through the harness rather than requiring the root `app.js` in a test yourself. It puts the fake database and S3 in place first, and it stubs simple-git so a test run never executes git (`testApp.gitCalls` records any attempt).
- Require the harness before anything that loads `app/config.js`. It pins the environment settings the tests rely on (a local `.env` cannot override them).
- The database and S3 bucket are in-memory fakes: inspect `testApp.db.collections.users`, `testApp.db.collections.items`, `testApp.db.writes` and `testApp.s3Bucket.objects` in assertions.
- The fake database only understands plain equality queries. Routes that depend on MongoDB operators or `ObjectId` conversion need a better fake or a different kind of test.
- Redirects are not followed, so assert on `response.status` and `response.location`.
- Files in `test/helpers/` do not end in `.test.js`, so the runner does not treat them as tests.

## How to add a new test

1. Create a new file in `/test`, for example `test/my-feature.test.js`.
2. Add:

```js
const test = require("node:test");
const assert = require("node:assert/strict");
```

3. Import the module under test.
4. Write small tests with one behavior per `test(...)` block.
5. Run `npm test`.

## Notes

- The test command intentionally scopes to `test/**/*.test.js` so old ad-hoc scripts are not auto-run.
- Prefer testing pure functions first; add mocks/stubs only when testing side effects (DB, S3, HTTP).
- Core app logic supports test dependency injection through:
  - `coreApp.__setTestDependencies({ db, s3Bucket, encryptor })`
  - `coreApp.__resetTestDependencies()`
