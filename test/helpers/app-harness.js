// Serves the real Express app (the root app.js) for HTTP-level tests, without git, MongoDB or S3.
//
// app.js expects a MongoDB connection and an S3 bucket, so this harness injects an in-memory
// database and S3 bucket before loading it.
//
// It also replaces simple-git with a stub before app.js is required. app.js once ran
// `git clean -f` at load, which deleted untracked files; the stub guarantees that a test run can
// never execute git, and `gitCalls` lets a test assert that loading the app runs no git command.
//
// Use startTestApp() rather than requiring the root app.js in a test yourself.

const Module = require("node:module");
const http = require("node:http");
const path = require("node:path");

const projectRoot = path.join(__dirname, "..", "..");

// Pin the settings these tests depend on. dotenv does not override variables that are already
// set, so a local .env cannot change them. This file must be required before app/config.js loads.
process.env.SECURE_SITE = "false";
process.env.SITE_DOMAIN = "localhost";
process.env.IMAGE_WIDTHS = "350";

if (!process.env.DEBUG) {
	// keep test output readable; run with DEBUG=app:* to see the app's debug log
	process.env.DEBUG = "app:error";
}


const stubSimpleGit = () => {
	const resolvedPath = require.resolve("simple-git", { paths: [projectRoot] });
	const calls = [];

	const simpleGit = () => ({
		clean: (...args) => {
			calls.push(["clean", ...args]);

			return Promise.resolve();
		},
		log: () => {
			calls.push(["log"]);
		}
	});

	const stubModule = new Module(resolvedPath);
	stubModule.filename = resolvedPath;
	stubModule.loaded = true;
	stubModule.exports = { simpleGit: simpleGit, CleanOptions: { FORCE: "f" } };

	require.cache[resolvedPath] = stubModule;

	return calls;
};

// In-memory stand-in for the app-utils MongoDB wrapper (global.db).
// Queries support plain equality on fields ({_id}, {username}, {userId}); a value that is an
// operator object such as {$in: [...]} is treated as matching everything.
const createFakeDb = () => {
	const collections = { users: [], items: [] };
	const writes = [];
	let nextId = 1;

	const docsFor = (collectionName) => {
		if (!collections[collectionName]) {
			collections[collectionName] = [];
		}

		return collections[collectionName];
	};

	const isOperatorObject = (value) => (
		value !== null
		&& typeof value === "object"
		&& Object.keys(value).some(key => key.startsWith("$"))
	);

	const matches = (doc, query) => Object.entries(query || {}).every(([key, value]) => (
		isOperatorObject(value) || String(doc[key]) === String(value)
	));

	return {
		collections: collections,
		writes: writes,

		countDocuments: async (collectionName, query) => docsFor(collectionName).filter(doc => matches(doc, query)).length,
		aggregate: () => ({ toArray: async () => [] }),
		findMany: async (collectionName, query) => docsFor(collectionName).filter(doc => matches(doc, query)),
		findOne: async (collectionName, query) => docsFor(collectionName).find(doc => matches(doc, query)) || null,

		insertOne: async (collectionName, document) => {
			// like the MongoDB driver, set _id on the document that was passed in
			document._id = `${collectionName}-${nextId++}`;

			docsFor(collectionName).push(document);
			writes.push({ op: "insertOne", collection: collectionName, id: document._id });

			return document._id;
		},
		updateOne: async (collectionName, query, changeObj) => {
			const doc = docsFor(collectionName).find(x => matches(x, query));
			if (doc && changeObj && changeObj.$set) {
				Object.assign(doc, changeObj.$set);
			}

			writes.push({ op: "updateOne", collection: collectionName, query: query });

			return { modifiedCount: doc ? 1 : 0 };
		},
		deleteOne: async (collectionName, query) => {
			const docs = docsFor(collectionName);
			const index = docs.findIndex(doc => matches(doc, query));
			if (index >= 0) {
				docs.splice(index, 1);
			}

			writes.push({ op: "deleteOne", collection: collectionName, query: query });

			return { deletedCount: index >= 0 ? 1 : 0 };
		},
		deleteMany: async (collectionName, query) => {
			const docs = docsFor(collectionName);
			const remaining = docs.filter(doc => !matches(doc, query));
			const deletedCount = docs.length - remaining.length;

			collections[collectionName] = remaining;
			writes.push({ op: "deleteMany", collection: collectionName, query: query });

			return { deletedCount: deletedCount };
		}
	};
};

const createFakeS3Bucket = () => {
	const objects = new Map();

	return {
		objects: objects,

		put: async (data, objectPath) => {
			objects.set(objectPath, data);
		},
		get: async (objectPath) => objects.get(objectPath) || null,
		del: async (objectPath) => {
			objects.delete(objectPath);
		}
	};
};

// Minimal HTTP client with its own cookie jar, i.e. one browser session.
// Redirects are not followed, so tests can assert on the status and Location header.
const createClient = (baseUrl) => {
	const cookies = new Map();

	const request = async (method, urlPath, options = {}) => {
		const headers = { ...(options.headers || {}) };

		if (cookies.size > 0) {
			headers.cookie = [...cookies].map(([name, value]) => `${name}=${value}`).join("; ");
		}

		// options.form: object sent as application/x-www-form-urlencoded
		// options.body: anything fetch accepts, e.g. a FormData for multipart uploads
		const body = options.form ? new URLSearchParams(options.form) : options.body;

		const response = await fetch(baseUrl + urlPath, {
			method: method,
			headers: headers,
			body: body,
			redirect: "manual",
			// a handler that never replies fails the test instead of hanging the run
			signal: AbortSignal.timeout(10000)
		});

		for (const setCookie of response.headers.getSetCookie()) {
			const pair = setCookie.split(";")[0];
			const separatorIndex = pair.indexOf("=");
			const name = pair.slice(0, separatorIndex);
			const value = pair.slice(separatorIndex + 1);

			if (value === "") {
				cookies.delete(name);

			} else {
				cookies.set(name, value);
			}
		}

		return {
			status: response.status,
			location: response.headers.get("location"),
			contentType: response.headers.get("content-type"),
			text: await response.text()
		};
	};

	return { request: request };
};

// options.users: [{ username, password, roles }] to create before the app starts.
// Each user gets the _id `user-<username>`.
const startTestApp = async (options = {}) => {
	const gitCalls = stubSimpleGit();

	const appUtils = require("../../app/app-utils");
	const coreApp = require("../../app/app.js");

	const db = createFakeDb();
	const s3Bucket = createFakeS3Bucket();

	for (const user of (options.users || [])) {
		db.collections.users.push({
			_id: `user-${user.username}`,
			username: user.username,
			passwordHash: await appUtils.passwordUtils.hash(user.password),
			roles: user.roles || []
		});
	}

	coreApp.__setTestDependencies({
		db: db,
		s3Bucket: s3Bucket,
		encryptor: {
			encrypt: (buffer) => buffer,
			decrypt: (buffer) => buffer
		}
	});

	// loaded only now, after the stub and the fakes are in place
	const expressApp = require("../../app.js");

	const server = http.createServer(expressApp);
	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));

	const baseUrl = `http://127.0.0.1:${server.address().port}`;

	return {
		baseUrl: baseUrl,
		db: db,
		s3Bucket: s3Bucket,
		gitCalls: gitCalls,

		createClient: () => createClient(baseUrl),

		close: async () => {
			server.closeAllConnections();
			await new Promise((resolve) => server.close(resolve));

			coreApp.__resetTestDependencies();
			delete global.db;
		}
	};
};


module.exports = {
	startTestApp: startTestApp
};
