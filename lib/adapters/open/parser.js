const { attr, childElements, closest, findAll, findFirst, hasClass, innerHtml, parseHtml, textOf } = require("./html");

const COVER_IMAGE_PATTERN = /((?:https?:)?\/\/[^|"'\s]+\.(?:jpe?g|png|gif|bmp|webp)(?:\?[^|"'\s]*)?)/gi;

function textFromCell(cell) {
  return textOf(cell, (element) => hasClass(element, "oclc-module-label"));
}

/** ASP.NET prefixes ids and names with the control path, only the end is stable. */
function idEndsWith(suffix) {
  return (element) => attr(element, "id").endsWith(suffix);
}

function isTag(tagName) {
  return (element) => element.tagName === tagName;
}

/**
 * The OPAC puts the volume of a series in front of the title: "1.; Alea Aquarius - …".
 * @param {string} text - Title cell text
 * @returns {{title: string, volume: string}} The title without the volume prefix, and the volume ("" if none)
 */
function splitVolume(text) {
  const match = /^(\d+)\.\s*;\s*(\S.*)$/.exec(text);
  return match ? { title: match[2], volume: match[1] } : { title: text, volume: "" };
}

function isPlaceholderCoverUrl(url) {
  return /emptyURL\.gif/i.test(url);
}

function normalizeCoverUrl(url) {
  if (!url) {
    return "";
  }

  if (url.startsWith("//")) {
    return `https:${url}`;
  }

  return url;
}

function extractCoverImageUrl(cell) {
  const img = findFirst(cell, isTag("img"));
  if (!img) {
    return "";
  }

  const candidates = [];

  for (const name of ["src", "data-sources", "data-devsources"]) {
    const matches = attr(img, name).match(COVER_IMAGE_PATTERN) || [];
    matches.forEach((match) => {
      candidates.push(normalizeCoverUrl(match));
    });
  }

  return candidates.find((candidate) => candidate.startsWith("http") && !isPlaceholderCoverUrl(candidate)) || "";
}

function parseGermanDate(value) {
  if (!value) {
    return null;
  }

  const match = String(value)
    .trim()
    .match(/^(\d{2})\.(\d{2})\.(\d{4})$/);
  if (!match) {
    return null;
  }

  const [, day, month, year] = match;
  return `${year}-${month}-${day}`;
}

function computeDayDelta(isoDate) {
  if (!isoDate) {
    return Number.POSITIVE_INFINITY;
  }

  const today = new Date();
  const startOfToday = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
  const due = new Date(`${isoDate}T00:00:00Z`).getTime();
  return Math.round((due - startOfToday) / 86400000);
}

function createDateFields(rawDateText) {
  const date = parseGermanDate(rawDateText || "");
  return { date, daysRemaining: computeDayDelta(date) };
}

function parseHeaderMap(row) {
  const map = new Map();
  // Some OPAC skins put a "select all" checkbox in a leading <td> before the
  // <th> columns, which shifts every column index by one. Walking th and td
  // together keeps the index aligned with the <td> columns of the data rows.
  childElements(row, "th", "td").forEach((cell, index) => {
    const html = innerHtml(cell);
    const text = textFromCell(cell);

    if (html.includes("Sort$Author") || text.includes("Author") || text.includes("Autor")) {
      map.set("author", index);
    } else if (html.includes("Sort$MediaGroup") || text.includes("MediaGroup") || text.includes("Mediengruppe")) {
      map.set("format", index);
    } else if (
      html.includes("Sort$DueDate") ||
      text.includes("DueDate") ||
      text.includes("Frist") ||
      text.includes("Fällig")
    ) {
      map.set("deadline", index);
    } else if (html.includes("Sort$Branch") || text.includes("Branch") || text.includes("Zweig")) {
      map.set("branch", index);
    } else if (text.includes("Titel") || text.includes("Title")) {
      map.set("title", index);
    } else if (text.includes("Cover")) {
      map.set("cover", index);
    }
  });

  if (!map.has("cover")) {
    map.set("cover", Math.max((map.get("title") ?? 1) - 1, 0));
  }

  return map;
}

function parseMediaTable(table, options = {}) {
  const items = [];
  let columnMap = null;
  const dateFieldName = options.dateFieldName || "dueDate";
  const itemType = options.itemType || "loan";
  const itemStatus = options.itemStatus || "loan";

  findAll(table, isTag("tr")).forEach((row) => {
    if (findFirst(row, isTag("th"))) {
      columnMap = parseHeaderMap(row);
      return;
    }

    const cells = childElements(row, "td");
    if (cells.length === 0) {
      return;
    }

    if (!columnMap) {
      columnMap = new Map([
        ["cover", 1],
        ["title", 2],
        ["author", 3],
        ["format", 4],
        ["branch", 5],
        ["deadline", 6],
      ]);
    }

    const cellText = (column) => textFromCell(cells[columnMap.get(column)]);

    let titleText = cellText("title");
    if (!titleText) {
      titleText = textFromCell(findFirst(row, isTag("a"))?.parentNode);
    }
    const { title, volume } = splitVolume(titleText);

    const dateFields = createDateFields(cellText("deadline"));

    const item = {
      title,
      volume,
      type: itemType,
      status: itemStatus,
      coverImageUrl: extractCoverImageUrl(cells[columnMap.get("cover")]),
      author: cellText("author"),
      format: cellText("format"),
      branch: cellText("branch"),
    };

    item[dateFieldName] = dateFields.date;
    item.daysRemaining = dateFields.daysRemaining;

    items.push(item);
  });

  return items.filter((item) => item.title);
}

function parseLoanTable(table) {
  return parseMediaTable(table, {
    itemType: "loan",
    itemStatus: "loan",
    dateFieldName: "dueDate",
  });
}

function parseReservationTable(table, options = {}) {
  return parseMediaTable(table, {
    itemType: "reservation",
    itemStatus: options.itemStatus || "reserved",
    dateFieldName: options.dateFieldName || "reservationDate",
  });
}

function isHiddenElement(element) {
  const style = attr(element, "style").toLowerCase();
  return /display\s*:\s*none/.test(style) || /visibility\s*:\s*hidden/.test(style);
}

function isPopupElement(element) {
  return Boolean(
    closest(
      element,
      (candidate) =>
        attr(candidate, "id").includes("Popup") ||
        /[pP]opup/.test(attr(candidate, "class")) ||
        attr(candidate, "role") === "dialog",
    ),
  );
}

function isNoticeElement(element) {
  return ["dnnFormWarning", "dnnFormInfo", "dnnFormMessage"].some((className) => hasClass(element, className));
}

function isIgnoredNoticeElement(element) {
  const id = attr(element, "id").toLowerCase();
  const ignoredIdPatterns = [
    "nodatareturned",
    "noloanesreturned",
    "noreservationsreturned",
    "watchlist",
    "passwordchangesuccesspopup",
  ];

  return ignoredIdPatterns.some((pattern) => id.includes(pattern));
}

function selectVisibleAccountNotice(document) {
  for (const element of findAll(document, isNoticeElement)) {
    if (isHiddenElement(element) || isPopupElement(element) || isIgnoredNoticeElement(element)) {
      continue;
    }

    const text = textOf(element);
    if (text) {
      return text;
    }
  }

  return "";
}

function hasAccountOverview(html) {
  return findFirst(parseHtml(html), idEndsWith("tpnlLoans_ucLoansView_grdViewLoans")) !== null;
}

function parseAccountHtml(html) {
  const document = parseHtml(html);
  const mainLoanTable = findFirst(document, idEndsWith("tpnlLoans_ucLoansView_grdViewLoans"));
  const remoteLoanTable = findFirst(document, idEndsWith("tpnlRemoteLoans_ucRemoteLoansView_grdViewRemoteLoans"));
  const reservationsTable = findFirst(document, idEndsWith("tpnlReservations_ucReservationsView_grdViewReservations"));
  const readyForPickupsTable = findFirst(
    document,
    idEndsWith("tpnlReservations_ucReservationsView_grdViewReadyForPickups"),
  );
  const ekzReservationsTable = findFirst(document, idEndsWith("tpnlEkz_ucekzView_ekzreservations"));

  let items = [];
  if (mainLoanTable) {
    items = items.concat(parseLoanTable(mainLoanTable));
  }
  if (remoteLoanTable) {
    items = items.concat(parseLoanTable(remoteLoanTable));
  }

  let reservations = [];
  if (reservationsTable) {
    reservations = reservations.concat(
      parseReservationTable(reservationsTable, {
        itemStatus: "reserved",
        dateFieldName: "reservationDate",
      }),
    );
  }
  if (readyForPickupsTable) {
    reservations = reservations.concat(
      parseReservationTable(readyForPickupsTable, {
        itemStatus: "readyForPickup",
        dateFieldName: "pickupDeadline",
      }),
    );
  }
  if (ekzReservationsTable) {
    reservations = reservations.concat(
      parseReservationTable(ekzReservationsTable, {
        itemStatus: "reserved",
        dateFieldName: "reservationDate",
      }),
    );
  }

  items.sort((left, right) => {
    if (left.daysRemaining !== right.daysRemaining) {
      return left.daysRemaining - right.daysRemaining;
    }
    return left.title.localeCompare(right.title, "de");
  });

  reservations.sort((left, right) => {
    if (left.status !== right.status) {
      return left.status === "readyForPickup" ? -1 : 1;
    }
    if (left.daysRemaining !== right.daysRemaining) {
      return left.daysRemaining - right.daysRemaining;
    }
    return left.title.localeCompare(right.title, "de");
  });

  const pendingFeesRaw = textOf(findFirst(document, idEndsWith("tpnlFees_ucFeesView_lblTotalSaldoData")));
  let pendingFees = pendingFeesRaw;
  if (pendingFeesRaw.startsWith("-")) {
    pendingFees = pendingFeesRaw.slice(1);
  } else if (pendingFeesRaw && /[1-9]/.test(pendingFeesRaw)) {
    pendingFees = `-${pendingFeesRaw}`;
  }

  const warning = selectVisibleAccountNotice(document);

  return {
    items,
    totalItems: items.length,
    reservations,
    totalReservations: reservations.length,
    pendingFees,
    validUntil: textOf(findFirst(document, idEndsWith("ucPatronAccountView_LblMembershipValidUntilData"))),
    warning,
  };
}

/**
 * Read the login form: target URL, hidden fields (__VIEWSTATE, __EVENTVALIDATION, ...)
 * and the names of the credential fields. Holds no credentials, so it can be kept and
 * posted again for another account or a later login.
 * @returns {{postUrl: string, hiddenFields: Array<[string, string]>, usernameName: string,
 *   passwordName: string, loginButton: [string, string]|null}}
 */
function parseLoginForm(html, accountUrl) {
  const form = findFirst(parseHtml(html), isTag("form"));

  if (!form) {
    throw new Error("Login form not found on the OPAC page.");
  }

  const inputs = findAll(form, isTag("input"));
  const inputByName = (suffix) => inputs.find((input) => attr(input, "name").endsWith(suffix));

  const hiddenFields = inputs
    .filter((input) => attr(input, "type").toLowerCase() === "hidden" && attr(input, "name"))
    .map((input) => [attr(input, "name"), attr(input, "value")]);

  const usernameField = inputByName("txtUsername");
  const passwordField = inputByName("txtPassword");
  const loginButton = inputByName("cmdLogin");

  if (!usernameField || !passwordField) {
    throw new Error("Login fields were not found on the OPAC page.");
  }

  const action = attr(form, "action") || accountUrl;

  return {
    postUrl: new URL(action, accountUrl).toString(),
    hiddenFields,
    usernameName: attr(usernameField, "name"),
    passwordName: attr(passwordField, "name"),
    loginButton: loginButton ? [attr(loginButton, "name"), attr(loginButton, "value") || "Login"] : null,
  };
}

/**
 * @param {object} loginForm - As returned by parseLoginForm
 * @param {{username: string, password: string}} credentials - Account credentials
 * @returns {{postUrl: string, body: string}} The login POST
 */
function buildLoginBody(loginForm, credentials) {
  const params = new URLSearchParams(loginForm.hiddenFields);
  params.set(loginForm.usernameName, credentials.username);
  params.set(loginForm.passwordName, credentials.password);
  if (loginForm.loginButton) {
    params.set(...loginForm.loginButton);
  }

  return { postUrl: loginForm.postUrl, body: params.toString() };
}

function buildLoginRequest(html, accountUrl, credentials) {
  return buildLoginBody(parseLoginForm(html, accountUrl), credentials);
}

module.exports = {
  buildLoginBody,
  buildLoginRequest,
  parseLoginForm,
  hasAccountOverview,
  parseAccountHtml,
  parseGermanDate,
};
