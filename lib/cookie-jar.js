/*
 * The cookies of one OPAC session, kept in memory only, and a fetch that uses them.
 *
 * fetch() follows redirects on its own but drops the cookies set on the way, and
 * a login answers with exactly such a redirect. So the redirects are followed here.
 */
const { isIP } = require("node:net");

const MAX_REDIRECTS = 20;
const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);

/** Directory of the request path, which a cookie without a Path belongs to (RFC 6265, 5.1.4). */
function defaultPath(pathname) {
  const end = pathname.lastIndexOf("/");
  return end > 0 ? pathname.slice(0, end) : "/";
}

function isWithinDomain(host, domain) {
  return host === domain || (!isIP(host) && host.endsWith(`.${domain}`));
}

function isWithinPath(pathname, path) {
  return pathname === path || pathname.startsWith(path.endsWith("/") ? path : `${path}/`);
}

/**
 * @param {string} header - One Set-Cookie header
 * @param {URL} url - Address of the response that set it
 * @returns {object|null} The cookie, or null when it is malformed or meant for a foreign domain
 */
function parseSetCookie(header, url) {
  const [pair, ...attributeParts] = header.split(";");
  const separator = pair.indexOf("=");
  const name = pair.slice(0, separator).trim();
  if (separator < 1 || !name) {
    return null;
  }

  const attributes = new Map(
    attributeParts.map((part) => {
      const [key, ...value] = part.split("=");
      return [key.trim().toLowerCase(), value.join("=").trim()];
    }),
  );

  const domain = (attributes.get("domain") || "").replace(/^\./, "").toLowerCase();
  if (domain && !isWithinDomain(url.hostname, domain)) {
    return null;
  }

  // Max-Age wins over Expires; without a valid one of them the cookie lasts as long as the jar.
  const maxAge = attributes.get("max-age") || "";
  const expires = /^-?\d+$/.test(maxAge) ? Date.now() + Number(maxAge) * 1000 : Date.parse(attributes.get("expires"));

  const path = attributes.get("path") || "";
  return {
    name,
    value: pair.slice(separator + 1).trim(),
    domain: domain || url.hostname,
    hostOnly: !domain,
    path: path.startsWith("/") ? path : defaultPath(url.pathname),
    secure: attributes.has("secure"),
    expiresAt: Number.isNaN(expires) ? Number.POSITIVE_INFINITY : expires,
  };
}

class CookieJar {
  constructor() {
    this.cookies = new Map();
  }

  /**
   * Keep one cookie. An expired one removes its predecessor, which is how a server deletes cookies.
   * @param {string} header - One Set-Cookie header
   * @param {string} requestUrl - Address of the response that set it
   */
  setCookie(header, requestUrl) {
    const cookie = parseSetCookie(header, new URL(requestUrl));
    if (!cookie) {
      return;
    }
    const key = [cookie.domain, cookie.path, cookie.name].join(";");
    if (cookie.expiresAt <= Date.now()) {
      this.cookies.delete(key);
    } else {
      this.cookies.set(key, cookie);
    }
  }

  /**
   * @param {string} requestUrl - Address about to be requested
   * @returns {string} Value of the Cookie header, empty when no cookie applies
   */
  getCookieString(requestUrl) {
    const { hostname, pathname, protocol } = new URL(requestUrl);
    const now = Date.now();
    return [...this.cookies.values()]
      .filter(
        (cookie) =>
          cookie.expiresAt > now &&
          (cookie.hostOnly ? hostname === cookie.domain : isWithinDomain(hostname, cookie.domain)) &&
          isWithinPath(pathname, cookie.path) &&
          (!cookie.secure || protocol === "https:"),
      )
      .sort((a, b) => b.path.length - a.path.length)
      .map((cookie) => `${cookie.name}=${cookie.value}`)
      .join("; ");
  }
}

/**
 * fetch() with the cookies of a jar, sent and stored on every hop of a redirect.
 * @param {Function} fetch - The fetch implementation
 * @param {CookieJar} jar - Cookies of the session
 * @param {string} url - Address to request
 * @param {object} init - fetch options with plain-object headers; one signal covers all hops
 * @returns {Promise<Response>} The first response that is not a redirect
 */
async function fetchWithCookies(fetch, jar, url, init) {
  let target = url;
  let options = init;

  for (let redirects = 0; ; redirects += 1) {
    const cookie = jar.getCookieString(target);
    const headers = cookie ? { ...options.headers, cookie } : options.headers;
    const response = await fetch(target, { ...options, headers, redirect: "manual" });
    for (const header of response.headers.getSetCookie()) {
      jar.setCookie(header, target);
    }

    const location = REDIRECT_STATUS.has(response.status) ? response.headers.get("location") : null;
    if (!location) {
      return response;
    }
    if (redirects >= MAX_REDIRECTS) {
      throw new Error(`OPAC redirected more than ${MAX_REDIRECTS} times`);
    }

    // Read to the end, so that the connection can be used for the next hop.
    await response.arrayBuffer();
    target = new URL(location, target).toString();

    // Like a browser: the form was handled, its result is fetched with a GET.
    if (response.status === 303 || (response.status < 303 && options.method === "POST")) {
      const getHeaders = { ...options.headers };
      delete getHeaders["content-type"];
      options = { ...options, method: "GET", body: undefined, headers: getHeaders };
    }
  }
}

module.exports = { CookieJar, fetchWithCookies };
