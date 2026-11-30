const noopEvent = () => ({
  addListener() {},
  removeListener() {},
  hasListener() {
    return false;
  },
});

function ensure(obj, key, defaultValue) {
  if (obj[key] == null) {
    obj[key] = defaultValue;
  }
  return obj[key];
}

const webNavigation = ensure(chrome, "webNavigation", {});
for (const event of ["onCommitted", "onHistoryStateUpdated", "onReferenceFragmentUpdated"]) {
  ensure(webNavigation, event, noopEvent());
}

const history = ensure(chrome, "history", {});
ensure(history, "search", () => Promise.resolve([]));
ensure(history, "onVisited", noopEvent());
ensure(history, "onVisitRemoved", noopEvent());

const bookmarks = ensure(chrome, "bookmarks", {});
ensure(bookmarks, "getTree", () => Promise.resolve([]));

const sessions = ensure(chrome, "sessions", {});
ensure(sessions, "restore", () => Promise.resolve());

const notifications = ensure(chrome, "notifications", {});
ensure(notifications, "create", () => Promise.resolve());
ensure(notifications, "onClicked", noopEvent());

const search = ensure(chrome, "search", {});
ensure(search, "query", ({ text, tabId, disposition }) => {
  const url = UrlUtils.createSearchUrl(text, Settings.get("searchUrl"));
  if (disposition == "NEW_TAB") {
    return chrome.tabs.create({ url });
  } else if (disposition == "NEW_WINDOW") {
    return chrome.windows.create({ url });
  } else if (tabId != null) {
    return chrome.tabs.update(tabId, { url });
  } else {
    return chrome.tabs.update({ url });
  }
});
