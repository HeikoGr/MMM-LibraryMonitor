/*
 * The few DOM queries the OPEN parser needs, on top of parse5 (the HTML5 parser
 * browsers' tree building is specified by). A missing element is null; every
 * helper accepts null, so lookups can be chained without checks.
 */

// MagicMirror loads every node_helper before it starts the server, so the
// parser is loaded on the first parse.
let parse5 = null;
function loadParse5() {
  parse5 ||= require("parse5");
  return parse5;
}

function parseHtml(html) {
  return loadParse5().parse(html);
}

function innerHtml(element) {
  return element ? loadParse5().serialize(element) : "";
}

/** The attribute value, or "" when the attribute or the element is missing. */
function attr(element, name) {
  return element?.attrs?.find((attribute) => attribute.name === name)?.value ?? "";
}

function hasClass(element, className) {
  return attr(element, "class").split(/\s+/).includes(className);
}

/** Child elements with one of the given tag names. */
function childElements(element, ...tagNames) {
  return (element?.childNodes ?? []).filter((node) => tagNames.includes(node.tagName));
}

/** All matching elements below root, in document order. */
function findAll(root, matches) {
  const found = [];
  // An explicit stack: the depth of a scraped page must not limit the walk.
  const stack = [...(root?.childNodes ?? [])].reverse();
  while (stack.length > 0) {
    const node = stack.pop();
    if (node.tagName && matches(node)) {
      found.push(node);
    }
    for (let index = (node.childNodes?.length ?? 0) - 1; index >= 0; index -= 1) {
      stack.push(node.childNodes[index]);
    }
  }
  return found;
}

function findFirst(root, matches) {
  return findAll(root, matches)[0] ?? null;
}

/** The element itself or its nearest matching ancestor. */
function closest(element, matches) {
  let node = element;
  while (node && !(node.tagName && matches(node))) {
    node = node.parentNode;
  }
  return node ?? null;
}

function rawText(node, skip) {
  if (node.nodeName === "#text") {
    return node.value;
  }
  if (node.tagName && skip?.(node)) {
    return "";
  }
  return (node.childNodes ?? []).map((child) => rawText(child, skip)).join("");
}

/**
 * Text content with collapsed whitespace.
 * @param {object|null} element - Element to read
 * @param {(element: object) => boolean} [skip] - Elements to leave out
 */
function textOf(element, skip) {
  return element ? rawText(element, skip).replace(/\s+/g, " ").trim() : "";
}

module.exports = { attr, childElements, closest, findAll, findFirst, hasClass, innerHtml, parseHtml, textOf };
