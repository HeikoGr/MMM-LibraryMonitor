const test = require("node:test");
const assert = require("node:assert/strict");

const { attr, closest, findAll, findFirst, hasClass, parseHtml, textOf } = require("../lib/adapters/open/html");
const { parseLoginForm } = require("../lib/adapters/open/parser");

const byTag = (tagName) => (element) => element.tagName === tagName;

test("findAll returns nested matches in document order", () => {
  const document = parseHtml("<div id=a><div id=b></div></div><div id=c></div>");
  assert.deepEqual(
    findAll(document, byTag("div")).map((element) => attr(element, "id")),
    ["a", "b", "c"],
  );
});

test("textOf decodes entities, collapses whitespace and leaves out skipped elements and comments", () => {
  const document = parseHtml("<p>T&uuml;r&nbsp; &amp;\n Tor<!-- no --><span class='x label'>Label</span></p>");
  assert.equal(
    textOf(findFirst(document, byTag("p")), (element) => hasClass(element, "label")),
    "Tür & Tor",
  );
});

test("a missing element reads as empty", () => {
  assert.equal(findFirst(parseHtml(""), byTag("table")), null);
  assert.equal(attr(null, "id"), "");
  assert.equal(textOf(undefined), "");
  assert.equal(closest(null, byTag("div")), null);
});

test("closest starts at the element itself", () => {
  const span = findFirst(parseHtml("<div><span></span></div>"), byTag("span"));
  assert.equal(closest(span, byTag("span")), span);
  assert.equal(closest(span, byTag("div")).tagName, "div");
  assert.equal(closest(span, byTag("table")), null);
});

test("parseLoginForm decodes field values and keeps hidden fields without a value", () => {
  const form = parseLoginForm(
    `<form action="/login?a=1&amp;b=2">
       <input type="HIDDEN" name="state" value="&quot;x&quot;">
       <input type="hidden" name="empty">
       <input type="hidden" value="unnamed">
       <input name="c$txtUsername"><input name="c$txtPassword">
     </form>`,
    "https://opac.example/konto",
  );
  assert.equal(form.postUrl, "https://opac.example/login?a=1&b=2");
  assert.deepEqual(form.hiddenFields, [
    ["state", '"x"'],
    ["empty", ""],
  ]);
  assert.equal(form.loginButton, null);
});
