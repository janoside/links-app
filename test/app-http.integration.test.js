const test = require("node:test");
const assert = require("node:assert/strict");

// Must be required before anything that loads app/config.js: it pins env settings and makes
// sure the app never runs git. See the comment at the top of the harness.
const { startTestApp } = require("./helpers/app-harness.js");

const sharp = require("sharp");

let testApp = null;

test.before(async () => {
	testApp = await startTestApp({
		users: [
			{ username: "alice", password: "alice-pw" },
			{ username: "root", password: "root-pw", roles: ["admin"] },
			{ username: "victim-a", password: "victim-pw" },
			{ username: "victim-b", password: "victim-pw" }
		]
	});
});

test.after(async () => {
	await testApp.close();
});

const loggedInClient = async (username, password) => {
	const client = testApp.createClient();
	const response = await client.request("POST", "/login", { form: { username: username, password: password } });

	assert.equal(response.status, 302);

	return client;
};

const findUser = (username) => testApp.db.collections.users.find(user => user.username == username);

const findItemFromRedirect = (location) => {
	assert.match(location, /^\/item\/.+/);

	const itemId = location.slice("/item/".length);

	return testApp.db.collections.items.find(item => item._id == itemId);
};


test("loading the app runs no git commands", () => {
	// app.js used to run `git clean -f` when it was loaded, deleting untracked files
	assert.deepEqual(testApp.gitCalls, []);
});

test("anonymous visitor gets the home page", async () => {
	const response = await testApp.createClient().request("GET", "/");

	assert.equal(response.status, 200);
	assert.match(response.contentType, /^text\/html/);
});

test("static files under public/ are served", async () => {
	const response = await testApp.createClient().request("GET", "/js/site.js");

	assert.equal(response.status, 200);
	assert.match(response.text, /copyTextToClipboard/);
});

test("unknown path renders the 404 error page", async () => {
	const response = await testApp.createClient().request("GET", "/no-such-page");

	assert.equal(response.status, 404);
	assert.match(response.contentType, /^text\/html/);
});

test("anonymous requests to /account and /admin are redirected to /", async () => {
	const client = testApp.createClient();

	const requests = [
		["GET", "/account"],
		["POST", "/account/delete"],
		["GET", "/admin"],
		["GET", "/admin/users"],
		["POST", "/admin/user/user-victim-a/delete"]
	];

	for (const [method, urlPath] of requests) {
		const response = await client.request(method, urlPath);

		assert.equal(response.status, 302, `${method} ${urlPath}`);
		assert.equal(response.location, "/", `${method} ${urlPath}`);
	}

	assert.ok(findUser("victim-a"));
});

test("wrong password does not log in", async () => {
	const client = testApp.createClient();

	const login = await client.request("POST", "/login", { form: { username: "alice", password: "not-her-password" } });
	assert.equal(login.status, 302);

	const account = await client.request("GET", "/account");
	assert.equal(account.status, 302);
	assert.equal(account.location, "/");
});

test("POST /login without a body is treated as a failed login, not a server error", async () => {
	// Express 5 leaves req.body undefined when nothing was parsed; app.js defaults it to {}
	const response = await testApp.createClient().request("POST", "/login");

	assert.equal(response.status, 302);
	assert.equal(response.location, "/");
});

test("logged-in user can open /account but not /admin", async () => {
	const client = await loggedInClient("alice", "alice-pw");

	const account = await client.request("GET", "/account");
	assert.equal(account.status, 200);

	const admin = await client.request("GET", "/admin");
	assert.equal(admin.status, 302);
	assert.equal(admin.location, "/");
});

test("non-admin cannot delete a user through POST /admin/user/:userId/delete", async () => {
	const client = await loggedInClient("alice", "alice-pw");

	const response = await client.request("POST", "/admin/user/user-victim-a/delete");

	assert.equal(response.status, 302);
	assert.equal(response.location, "/");
	assert.ok(findUser("victim-a"));
});

test("admin can open /admin and delete a user", async () => {
	const client = await loggedInClient("root", "root-pw");

	const admin = await client.request("GET", "/admin");
	assert.equal(admin.status, 200);

	const response = await client.request("POST", "/admin/user/user-victim-b/delete");

	assert.equal(response.status, 302);
	assert.equal(response.location, "/admin/users");
	assert.equal(findUser("victim-b"), undefined);
});

test("POST /new-note stores a note with normalized tags", async () => {
	const client = await loggedInClient("alice", "alice-pw");

	const response = await client.request("POST", "/new-note", { form: { text: "# hello\n\nnote body", tags: "  Work,Personal " } });

	assert.equal(response.status, 302);

	const item = findItemFromRedirect(response.location);

	assert.ok(item);
	assert.equal(item.type, "note");
	assert.equal(item.username, "alice");
	assert.equal(item.userId, "user-alice");
	assert.equal(item.text, "# hello\n\nnote body");
	assert.deepEqual(item.tags, ["work", "personal"]);
});

test("POST /new-image resizes the upload and stores it in S3", async () => {
	const client = await loggedInClient("alice", "alice-pw");

	const png = await sharp({ create: { width: 800, height: 400, channels: 3, background: { r: 10, g: 90, b: 160 } } }).png().toBuffer();

	const form = new FormData();
	form.append("text", "an image");
	form.append("img", new Blob([png], { type: "image/png" }), "pic.png");

	const response = await client.request("POST", "/new-image", { body: form });

	assert.equal(response.status, 302);

	const item = findItemFromRedirect(response.location);

	assert.ok(item);
	assert.equal(item.hasImage, true);
	assert.deepEqual(item.imageSizes, ["w350"]);

	const stored = testApp.s3Bucket.objects.get(`img/${item._id}/w350`);
	assert.ok(stored);

	const metadata = await sharp(stored).metadata();
	assert.equal(metadata.format, "png");
	assert.equal(metadata.width, 350);
	assert.equal(metadata.height, 175);
});

test("POST /new-file stores the uploaded bytes in S3", async () => {
	const client = await loggedInClient("alice", "alice-pw");

	const fileBytes = Buffer.alloc(100000, 7);

	const form = new FormData();
	form.append("text", "a file");
	form.append("file", new Blob([fileBytes], { type: "application/octet-stream" }), "data.bin");

	const response = await client.request("POST", "/new-file", { body: form });

	assert.equal(response.status, 302);

	const item = findItemFromRedirect(response.location);

	assert.ok(item);
	assert.equal(item.hasFile, true);

	const stored = testApp.s3Bucket.objects.get(`file/${item._id}`);
	assert.ok(stored);
	assert.equal(Buffer.compare(stored, fileBytes), 0);
});
