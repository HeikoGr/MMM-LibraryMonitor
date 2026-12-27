const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { fetch } = require("undici");

const { CookieJar, fetchWithCookies } = require("../lib/cookie-jar");

const PAGE = "https://opac.example/stadt/Mein-Konto";

/** Jar after the given Set-Cookie headers from PAGE. */
function jarWith(...headers) {
  const jar = new CookieJar();
  for (const header of headers) {
    jar.setCookie(header, PAGE);
  }
  return jar;
}

test("cookies are sent back with their value untouched, a new one replaces the old", () => {
  const jar = jarWith("a=1; path=/", 'token="x=="; Path=/; HttpOnly', "a=2; path=/", "empty=; path=/");

  assert.equal(jar.getCookieString(PAGE), 'a=2; token="x=="; empty=');
});

test("malformed cookies are ignored", () => {
  assert.equal(jarWith("novalue", "=x", " =x", "").getCookieString(PAGE), "");
});

test("a server deletes a cookie by letting it expire", () => {
  const deletions = ["expires=Tue, 12-Oct-1999 04:00:00 GMT", "Expires=Thu, 01 Jan 1970 00:00:00 GMT", "Max-Age=0"];
  for (const deletion of deletions) {
    assert.equal(jarWith("a=1; path=/", `a=; ${deletion}; path=/`).getCookieString(PAGE), "", deletion);
  }
});

test("a cookie expires on its own, Max-Age wins over Expires, an unreadable date is ignored", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-01-01T00:00:00Z") });
  const jar = jarWith(
    "short=1; Max-Age=60; Expires=Fri, 01 Jan 2027 00:00:00 GMT; path=/",
    "session=1; path=/",
    "odd=1; expires=soon; path=/",
  );
  assert.equal(jar.getCookieString(PAGE), "short=1; session=1; odd=1");

  t.mock.timers.tick(61 * 1000);
  assert.equal(jar.getCookieString(PAGE), "session=1; odd=1");
});

test("a cookie stays with its host unless it names the domain", () => {
  const jar = jarWith("host=1; path=/", "shared=1; Domain=.example; path=/", "foreign=1; Domain=other.test; path=/");

  assert.equal(jar.getCookieString("https://opac.example/"), "host=1; shared=1");
  assert.equal(jar.getCookieString("https://sub.opac.example/"), "shared=1");
  assert.equal(jar.getCookieString("https://notopac.example.test/"), "");
  assert.equal(jar.getCookieString("https://other.test/"), "");
});

test("path and Secure limit where a cookie goes, the longer path comes first", () => {
  const jar = jarWith("root=1; path=/", "dir=1", "deep=1; path=/stadt/Mein-Konto", "secure=1; path=/; Secure");

  assert.equal(jar.getCookieString(PAGE), "deep=1; dir=1; root=1; secure=1");
  assert.equal(jar.getCookieString("https://opac.example/stadtplan"), "root=1; secure=1");
  assert.equal(jar.getCookieString("http://opac.example/"), "root=1");
});

/** Start a local server; `requests` lists what it received. */
async function startServer(t, answer) {
  const requests = [];
  const server = http.createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => {
      body += chunk;
    });
    request.on("end", () => {
      requests.push({ method: request.method, url: request.url, headers: request.headers, body });
      const [status, headers, text = ""] = answer(request);
      response.writeHead(status, headers).end(text);
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return { base: `http://127.0.0.1:${server.address().port}`, requests };
}

test("a login keeps the cookies set on its redirect and fetches the result with a GET", async (t) => {
  const { base, requests } = await startServer(t, ({ url }) =>
    url === "/login"
      ? [302, { location: "/account", "set-cookie": ["auth=ok; path=/; HttpOnly", "old=; Max-Age=0; path=/"] }]
      : [200, {}, "account page"],
  );
  const jar = new CookieJar();
  jar.setCookie("old=1; path=/", base);

  const response = await fetchWithCookies(fetch, jar, `${base}/login`, {
    method: "POST",
    headers: { "user-agent": "test", "content-type": "application/x-www-form-urlencoded" },
    body: "user=1",
  });

  assert.equal(await response.text(), "account page");
  const [post, get] = requests;
  assert.deepEqual([post.method, post.body, post.headers.cookie], ["POST", "user=1", "old=1"]);
  assert.deepEqual([get.method, get.url, get.body, get.headers.cookie], ["GET", "/account", "", "auth=ok"]);
  assert.equal(get.headers["user-agent"], "test");
  assert.equal(get.headers["content-type"], undefined);
});

test("a 307 repeats the POST", async (t) => {
  const { base, requests } = await startServer(t, ({ url }) => (url === "/a" ? [307, { location: "b" }] : [200, {}]));

  await fetchWithCookies(fetch, new CookieJar(), `${base}/a`, { method: "POST", headers: {}, body: "x=1" });

  assert.deepEqual(
    requests.map(({ method, url, body }) => [method, url, body]),
    [
      ["POST", "/a", "x=1"],
      ["POST", "/b", "x=1"],
    ],
  );
});

test("a redirect loop ends with an error", async (t) => {
  const { base, requests } = await startServer(t, () => [302, { location: "/" }]);

  await assert.rejects(fetchWithCookies(fetch, new CookieJar(), base, {}), /redirected more than 20 times/);
  assert.equal(requests.length, 21);
});
