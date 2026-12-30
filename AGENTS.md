# AGENTS.md

Guidance for coding agents working in this repository. Human-facing docs are `README.md` and `docs/`.

## What this is

Links App (links.rest): a personal organizer for links, notes, images and files, with tags and search.

- Node.js, CommonJS, Express 5, Pug views, in-memory sessions (`memorystore`).
- MongoDB for users and items. S3 for image and file blobs, which are encrypted before upload.
- Bootstrap 5.3 SCSS, compiled with Dart Sass into CSS that is committed.
- Production runs Node 24 on Ubuntu behind nginx, under pm2 (`docs/server-setup.md`).

## Read this first

1. **`app/app-utils` is a git submodule.** If that directory is empty, run `git submodule update --init --recursive` before anything else. Running `npm install` or `npm update` without it strips its dependencies (mongodb, the AWS SDK) from `npm-shrinkwrap.json`.
2. **Do not read or edit `.env`.** Configuration comes from environment variables. `.env-sample` lists them and `app/config.js` shows the defaults.
3. **Do not change files under `app/app-utils/` as part of a change here.** It is a separate repository (`janoside/app-utils`). A change there needs its own commit, then a submodule pointer bump here.
4. **Do not start the app to check a change.** `npm start` needs a running MongoDB and S3 settings, and on startup it creates the admin user and runs data migrations against whatever database it reaches. Use the test harness instead (see Testing).

## Layout

| Path | What it holds |
|---|---|
| `bin/main.js` | HTTP server entry. Loads `app.js`, listens on `PORT` (default 3000), then calls `app.onStartup()` to connect to MongoDB and run migrations. |
| `app.js` | The Express app: session, body parsers, remember-me login, per-request locals, router mounts, error handler. |
| `app/app.js` | Core logic: authentication, creating and updating items, image resizing (sharp), S3 upload, account deletion. |
| `app/config.js` | Reads environment variables into `global.appConfig`. |
| `app/dbSetup.js` | Collections, indexes, connection, data migrations. |
| `app/app-utils/` | Submodule: MongoDB wrapper, S3, encryption, password hashing, misc utils. |
| `routes/` | `rootRouter.js` (most pages), `accountRouter.js`, `adminRouter.js`, `imgRouter.js`, `fileRouter.js`. |
| `views/` | Pug templates. Shared mixins are in `views/shared/`. |
| `public/scss/` | Stylesheet sources. The compiled output is committed in `public/style/`. |
| `public/js/`, `public/font/` | Vendored front-end files (Bootstrap bundle, jQuery, Masonry, icon font). npm does not manage them. |
| `test/` | Tests. `test/helpers/app-harness.js` is the app harness. |
| `docs/` | Server setup, backups, testing guide, schema notes. |
| `tools/`, `conf/` | Python backup and restore scripts; nginx config. |

## Commands

- `npm test` runs everything in `test/**/*.test.js`. It needs no database, S3, network or `.env`.
- `npm run css` rebuilds `public/style/light.css` and `dark.css` with their source maps. Run it after changing SCSS or bumping `bootstrap` or `sass`, and include the regenerated files in the change.
- There is no linter, formatter or type check.
- Do not rely on these scripts, they are broken:
  - `npm run css-debug`: sass rejects its arguments.
  - `npm run test-s3` and `npm run test-encryptor`: they point at files that do not exist. The real ones are in `app/app-utils/test/` and talk to real AWS.
  - `npm run test:image-debug`: needs the undeclared `gm` package and a hard-coded local path.

## Code conventions

- CommonJS `require`, tabs for indentation, semicolons, mostly double quotes.
- Route handlers are `async` and wrapped in `asyncHandler(...)` from `express-async-handler`.
- Database access goes through the global `db` object (the app-utils wrapper), not the MongoDB driver: `db.findOne("items", query)`, `findMany`, `insertOne` (returns the new id), `updateOne(collection, query, {$set: ...})`, `deleteOne`, `deleteMany`, `countDocuments`, `aggregate(collection, pipeline).toArray()`.
- To show the user a message, set `req.session.userMessage` and `req.session.userMessageType` (a Bootstrap colour name such as `success` or `danger`), then redirect.
- Log errors with `utils.logError("<unique id>", err)`. Other logging uses `debug` with `app:*` namespaces.
- Express 5 path syntax applies: a bare `"*"` route throws at startup. For a guard that covers a whole router, use path-less `router.use(fn)`.
- `accountRouter.js` and `adminRouter.js` each start with such a guard. Add new routes below it so they stay protected.
- `req.body` is always an object: `app.js` defaults it to `{}` when no body was parsed.

## Testing

- The runner is `node:test` with `node:assert/strict`, one behaviour per `test(...)`. See `docs/testing.md`.
- For core logic, inject fakes with `coreApp.__setTestDependencies({ db, s3Bucket, encryptor })` and undo it in `t.after` (see `test/core-app-flows.test.js`).
- For anything involving middleware, routing, sessions, guards or uploads, use `startTestApp()` from `test/helpers/app-harness.js` (see `test/app-http.integration.test.js`). It serves the real `app.js` on a local port with an in-memory database and S3, so it needs no services. It also stubs simple-git, so a test run never executes git.
- A fake `insertOne` must set `_id` on the document it is given, as the MongoDB driver does. Upload handlers read `item._id` afterwards and never reply if it is missing.
- Each router creates its own S3 bucket object when it loads, and `__setTestDependencies` does not replace it. Routes that use it (serving images and files, deleting an image or file item) would call real AWS, so do not exercise them in tests.
- Tests cannot cover real MongoDB, real S3, or how pages look in a browser. Say so when you report a change that touches those.
- A change to the MongoDB driver or the app-utils wrapper needs a run against a real MongoDB. A throwaway one works (for example `mongodb-memory-server` in a scratch folder, with auth enabled because the wrapper requires a username); ask the owner before downloading it.

## Dependencies

- The lockfile is `npm-shrinkwrap.json`. Keep it in the same change as `package.json`.
- Check the `engines` of anything you add or bump against Node 24 (production), not only the local Node.
- `sass` stays on 1.x. Bootstrap 5.3's SCSS does not compile on sass 2, and the SCSS here uses `lighten()` and `darken()`, which sass 2 removed.
- `marked` is ESM-only and loaded with `require()`, which needs Node 20.19 or later. `mongodb` 7 needs the same.
- `mongodb` and `@aws-sdk/client-s3` belong to app-utils. The ranges in its `package.json` decide what is allowed, and this repo's lockfile decides the exact versions; app-utils' own `npm-shrinkwrap.json` is ignored here. A major bump is made in app-utils, then picked up here by moving the submodule pointer and running `npm install`.
- Keep a single copy of `mongodb`. Never run a full `npm install` inside `app/app-utils`; use `npm install --package-lock-only` there. A second copy makes mongodb 7 reject ObjectIds created by the other one (`BSONVersionError`).
- `dotenv` is held at 16. Versions 17 and later print a line on startup unless `quiet: true` is passed.
- Updating `bootstrap` or `bootstrap-icons` in npm changes the compiled CSS only. The vendored JS bundle and icon font in `public/` have to be copied by hand.

## Changes and commits

- The owner reviews and commits. Keep each changeset small and self-contained, list exactly which files belong to it, and propose a commit message. Leave unrelated uncommitted edits alone.
- Commit subjects are short and lowercase, for example `nginx config: larger uploads`.
- Use read-only git (`status`, `diff`, `log`, `show`) freely to check the state of the repo instead of guessing. Stage files when asked. Never commit or push.
- Under Claude Code, `.claude/settings.json` denies `git commit`, `git push` and access to `.env`. Do not work around those rules.
- For dependency work, review first, then update in separate steps (in-range updates, then each major version on its own), running `npm test` after each.

## Known issues

These exist today and are not fixed. Do not fix them in passing; mention them if they affect your change.

- Markdown notes are rendered with `marked.parse(...)` and inserted unescaped (`views/shared/item-mixins.pug`), so raw HTML in a note reaches the page, including public share pages.
- Routes that redirect back (`/changeSetting`, `/item/:itemId/pin` and `unpin`, `/favorite-tags/add` and `remove`) redirect to `undefined` when the request has no `Referer` header.
- `GET /item/:itemId` returns a 500 instead of a 404 when the item does not exist or the id is malformed.
- `dark.scss` imports Bootstrap twice (once through `main.scss`), which doubles the size of `dark.css`.
- `public/js/bootstrap.bundle.min.js` is Bootstrap 5.3.1, while the CSS is built from the newer npm version.
