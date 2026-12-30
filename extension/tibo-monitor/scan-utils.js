(function (global) {
  "use strict";

  function selectNewestParsedTweet(current, candidate) {
    if (!candidate || typeof candidate.tweetId !== "string" || candidate.tweetId.length === 0) {
      return current || null;
    }

    const timestamp = new Date(candidate.createdAt).getTime();
    if (!Number.isFinite(timestamp)) return current || null;
    if (current && timestamp <= current.timestamp) return current;

    return {
      tweetId: candidate.tweetId,
      createdAt: new Date(timestamp).toISOString(),
      timestamp,
    };
  }

  function getTimelineSource(urlString) {
    if (!urlString) return null;
    try {
      const url = new URL(urlString);
      const host = url.hostname.toLowerCase();
      if (host !== "x.com" && host !== "twitter.com") return null;
      const pathname = url.pathname.replace(/\/+$/, "") || "/";
      if (pathname === "/thsottiaux") return "profile";
      if (pathname === "/thsottiaux/with_replies") return "with_replies";
      return null;
    } catch {
      return null;
    }
  }

  function isTiboStatusUrl(urlString) {
    if (!urlString) return false;
    try {
      const url = new URL(urlString);
      const host = url.hostname.toLowerCase();
      if (host !== "x.com" && host !== "twitter.com") return false;
      const pathname = url.pathname.replace(/\/+$/, "") || "/";
      return /^\/thsottiaux\/status\/\d+$/i.test(pathname);
    } catch {
      return false;
    }
  }

  function shouldRestoreMonitoredTimeline(urlString, monitoredTimeline) {
    return (
      (monitoredTimeline === "profile" || monitoredTimeline === "with_replies")
      && isTiboStatusUrl(urlString)
      && getTimelineSource(urlString) === null
    );
  }

  function createTimelineRestoreGate(debounceMs = 3000, now = () => Date.now()) {
    let inFlight = false;
    let lastRequestedAt = Number.NEGATIVE_INFINITY;

    return {
      tryStart() {
        const currentTime = now();
        if (!Number.isFinite(currentTime)) return false;
        if (inFlight || currentTime - lastRequestedAt < debounceMs) return false;
        inFlight = true;
        lastRequestedAt = currentTime;
        return true;
      },
      finish() {
        inFlight = false;
      },
      reset() {
        inFlight = false;
        lastRequestedAt = Number.NEGATIVE_INFINITY;
      },
    };
  }

  function getDocumentTypeDeclaration(documentRef) {
    const doctype = documentRef?.doctype;
    if (!doctype) return "";

    const name = String(doctype.name || "html");
    if (doctype.publicId) {
      const systemId = doctype.systemId ? ` "${doctype.systemId}"` : "";
      return `<!DOCTYPE ${name} PUBLIC "${doctype.publicId}"${systemId}>`;
    }
    if (doctype.systemId) {
      return `<!DOCTYPE ${name} SYSTEM "${doctype.systemId}">`;
    }
    return `<!DOCTYPE ${name}>`;
  }

  function captureRawDomToDownload(
    documentRef,
    urlApi,
    BlobConstructor,
    nowValue,
    scheduleRevoke,
  ) {
    const documentObject = documentRef || global.document;
    const objectUrlApi = urlApi || global.URL;
    const BlobClass = BlobConstructor || global.Blob;
    const documentElement = documentObject?.documentElement;

    if (!documentElement || typeof documentElement.outerHTML !== "string") {
      throw new Error("dom_unavailable");
    }
    if (
      !objectUrlApi
      || typeof objectUrlApi.createObjectURL !== "function"
      || typeof objectUrlApi.revokeObjectURL !== "function"
    ) {
      throw new Error("download_api_unavailable");
    }
    if (typeof BlobClass !== "function") {
      throw new Error("blob_api_unavailable");
    }

    const doctype = getDocumentTypeDeclaration(documentObject);
    const html = `${doctype ? `${doctype}\n` : ""}${documentElement.outerHTML}`;
    const date = nowValue == null ? new Date() : new Date(nowValue);
    if (Number.isNaN(date.getTime())) throw new Error("invalid_capture_time");

    const filename = `tibo-with-replies-dom-${date.toISOString().replace(/[:.]/g, "-")}.html`;
    const blob = new BlobClass([html], { type: "text/html;charset=utf-8" });
    const objectUrl = objectUrlApi.createObjectURL(blob);
    const link = documentObject.createElement("a");
    link.href = objectUrl;
    link.download = filename;
    link.style.display = "none";

    try {
      const parent = documentObject.body || documentElement;
      parent.appendChild(link);
      link.click();
      link.remove();
    } catch (error) {
      objectUrlApi.revokeObjectURL(objectUrl);
      throw error;
    }

    const revoke = () => objectUrlApi.revokeObjectURL(objectUrl);
    if (typeof scheduleRevoke === "function") {
      scheduleRevoke(revoke, 1000);
    } else if (typeof global.setTimeout === "function") {
      global.setTimeout(revoke, 1000);
    }

    return {
      filename,
      characterCount: html.length,
    };
  }

  const NEW_ARTICLE = 'article[role="none"]';
  const NEW_QUOTE = '[data-slot="embedded-tweet-frame"]';
  const NEW_BODY = 'div[dir="auto"][lang]';
  const NEW_HEADER = '[class~="@container/post"]';
  const SNOWFLAKE_EPOCH_MS = 1288834974657n;

  function isNewArticle(article) {
    // Role and main-landmark wrappers can change independently of X's post
    // header. A structurally owned header is also a valid candidate; the
    // author/permalink/body checks below still have to pass before sending.
    return article?.matches?.('article') === true
      && !article.matches('article[data-testid="tweet"]')
      && (article.matches(NEW_ARTICLE) || Boolean(getNewPostHeader(article)));
  }

  function getTimelineArticles(root) {
    const primary = Array.from(root.querySelectorAll('article[data-testid="tweet"], main article[role="none"]'));
    const structural = Array.from(root.querySelectorAll('article')).filter(isNewArticle);
    return Array.from(new Set([...primary, ...structural]))
      .filter((article) => !article.parentElement?.closest('article') && !article.closest?.(NEW_QUOTE));
  }

  function newOwnElements(article, selector) {
    return Array.from(article.querySelectorAll(selector)).filter((el) =>
      el.closest("article") === article && !el.parentElement?.closest(NEW_QUOTE));
  }

  function getNewPostHeader(article) {
    const headers = newOwnElements(article, NEW_HEADER);
    return headers.length === 1 ? headers[0] : null;
  }

  function getNewPostFields(article) {
    const header = getNewPostHeader(article);
    const candidates = Array.from(header?.querySelectorAll('a[data-base-ui-tooltip-trigger][href]') || []);
    const links = candidates.filter((link) => extractQuoteTweetUrl(link.getAttribute("href")));
    if (links.length !== 1) return {};
    const link = links[0];
    const parsed = extractQuoteTweetUrl(link.getAttribute("href"));
    const ownHandleLink = Array.from(header.querySelectorAll('a[href]')).some((author) =>
      extractHandleFromHref(author.getAttribute("href"))?.toLowerCase() === parsed.handle.toLowerCase()
      && author.textContent.trim().toLowerCase() === parsed.handle.toLowerCase());
    if (!ownHandleLink) return {};

    return {
      tweetId: parsed.url.split("/status/")[1],
      tweetUrl: parsed.url,
      authorHandle: parsed.handle,
      link,
    };
  }

  function getPendingStreamedSegment(article, header) {
    const doc = article.ownerDocument;
    if (doc?.visibilityState !== "hidden" || !getTimelineSource(doc.location?.href)) return null;
    // X streams the current timeline into a hidden React Suspense segment
    // before its replacement script runs. A background tab can stay pending.
    // Recognize only this exact, already delivered timeline, not generic hidden
    // content, alternate views, quotes, or an independently hidden post.
    const segment = article.closest('div[hidden][id^="S:"]');
    const match = /^S:([0-9a-f]+)$/i.exec(segment?.id || "");
    if (!match || segment.parentElement !== doc.body || segment.getAttribute("hidden") !== ""
        || segment.getAttribute("aria-hidden") === "true" || !segment.contains(header)
        || segment.style.display || segment.style.visibility || segment.style.contentVisibility) return null;
    const boundaryId = `B:${match[1]}`;
    const boundary = doc.getElementById(boundaryId);
    const mains = doc.querySelectorAll("main");
    if (mains.length !== 1 || !boundary?.matches("template") || !mains[0].contains(boundary)
        || boundary.closest('[hidden], [aria-hidden="true"]') || mains[0].querySelector("article")
        || boundary.previousSibling?.nodeType !== 8 || !/^\$[?~]$/.test(boundary.previousSibling.nodeValue || "")) return null;
    if (doc.querySelectorAll(`[id="${segment.id}"]`).length !== 1
        || doc.querySelectorAll(`[id="${boundaryId}"]`).length !== 1) return null;
    // Validate the public React replacement marker without executing any script.
    const replacement = `$RC("${boundaryId}","${segment.id}")`;
    const hasReplacement = Array.from(doc.body.children).some(node => node.tagName === "SCRIPT"
      && String(node.textContent || "").trim().replace(/;$/, "").endsWith(replacement));
    if (!hasReplacement) return null;
    const entrySelector = 'div[role="article"][data-navigation-stop][data-href]';
    const entry = article.parentElement;
    const identity = getNewPostFields(article);
    if (!entry?.matches(entrySelector) || !identity.tweetUrl
        || extractQuoteTweetUrl(entry.getAttribute("data-href"))?.url !== identity.tweetUrl
        || entry.querySelectorAll(":scope > article").length !== 1) return null;
    // A duplicate permalink can be a competing stale or prefetched representation.
    const copies = Array.from(doc.querySelectorAll(entrySelector)).filter(node =>
      extractQuoteTweetUrl(node.getAttribute("data-href"))?.url === identity.tweetUrl);
    return copies.length === 1 ? segment : null;
  }

  function getStreamedBodyText(body) {
    // innerText on an unrendered subtree degrades to textContent, swallowing
    // explicit line breaks and including hidden descendants. Walk only this
    // verified body and preserve line breaks while omitting hidden children.
    const view = body.ownerDocument.defaultView;
    function read(node) {
      if (node.nodeType === 3) return node.nodeValue || "";
      if (node.nodeType !== 1) return "";
      if (node !== body) {
        if (node.matches('script, style, template, noscript, [hidden], [aria-hidden="true"]')) return "";
        const style = view.getComputedStyle(node);
        if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse"
            || style.contentVisibility === "hidden") return "";
        if (node.tagName === "BR") return "\n";
      }
      return Array.from(node.childNodes, read).join("");
    }
    return read(body);
  }

  function discoverNewBody(article) {
    const header = getNewPostHeader(article);
    const sibling = header?.nextElementSibling;
    if (!sibling) return { body: null, status: "no_sibling" };
    // X may wrap the author body or use an inline element for short text.
    // Only accept a uniquely identified, visible, owned body within the
    // immediate header-adjacent sibling. Never search other post regions.
    const selector = 'div[dir="auto"][lang], span[dir="auto"][lang]';
    const candidates = sibling.matches(selector)
      ? [sibling]
      : Array.from(sibling.querySelectorAll(selector));
    const isOwned = (body) => body.closest("article") === article && !body.closest(NEW_QUOTE);
    const owned = candidates.filter(isOwned);
    // Distinguish body-local hiding from hiding shared with its verified
    // header. Record only bounded reason codes, not DOM or style values.
    // Only the separately verified streamed segment may bypass its own hiding.
    const hiddenReason = (body, streamedSegment = null) => {
      const scoped = (reason, node) => node.contains(header) ? reason + "_shared" : reason;
      let explicit = body.closest('[hidden], [aria-hidden="true"]');
      if (explicit === streamedSegment && streamedSegment) {
        explicit = streamedSegment.parentElement?.closest('[hidden], [aria-hidden="true"]');
      }
      if (explicit) return scoped(explicit.hasAttribute("hidden") ? "hidden_attribute" : "hidden_aria", explicit);
      const view = body.ownerDocument?.defaultView;
      if (!view) return "hidden_view";
      const ancestors = [];
      for (let element = body; element; element = element.parentElement) ancestors.push(element);
      // Check from the root so inherited visibility is attributed to its
      // actual shared ancestor, rather than every child of that ancestor.
      for (const element of ancestors.reverse()) {
        const style = view.getComputedStyle(element);
        if (style.display === "none" && element !== streamedSegment) return scoped("hidden_display", element);
        if (style.visibility === "hidden" || style.visibility === "collapse") return scoped("hidden_visibility", element);
        if (style.contentVisibility === "hidden") return scoped("hidden_content", element);
      }
      return null;
    };
    const ownership = owned.map(body => ({body, reason: hiddenReason(body)}));
    const eligible = ownership.filter(candidate => !candidate.reason).map(candidate => candidate.body);
    const visible = eligible.filter((body) => body.getClientRects().length > 0);
    // A background X tab can keep the verified author body in the DOM while
    // Chrome skips its layout boxes. Do not require rectangles in this case;
    // reject explicitly hidden content except the verified pending stream below.
    const background = article.ownerDocument?.visibilityState === "hidden";
    if (background && owned.length === 1 && ownership[0].reason === "hidden_attribute_shared") {
      const segment = getPendingStreamedSegment(article, header);
      if (segment && !hiddenReason(owned[0], segment)) {
        return { body: owned[0], status: "background_streamed" };
      }
    }
    if (background && eligible.length === 1 && visible.length === 0) {
      return { body: eligible[0], status: "background" };
    }
    if ((background ? eligible : visible).length > 1) return { body: null, status: "ambiguous" };
    if (visible.length === 1) return { body: visible[0], status: visible[0] === sibling ? "direct" : "wrapped" };
    if (eligible.length > 0) return { body: null, status: "rectless" };
    if (owned.length > 0) {
      const reasons = new Set(ownership.map(candidate => candidate.reason));
      return { body: null, status: reasons.size === 1 ? ownership[0].reason : "hidden" };
    }
    const elsewhere = Array.from(article.querySelectorAll(selector)).some(isOwned);
    return { body: null, status: elsewhere ? "outside" : "no_candidate" };
  }

  function resolveSnowflakeTimestamp(id, now) {
    // X published this 64-bit ID layout in twitter-archive/snowflake (snowflake-2010).
    // Decode the public permalink, never the rounded relative time or the local scan clock.
    if (!/^\d{17,19}$/.test(id || "")) return "";
    const value = BigInt(id);
    if (value >= (1n << 63n)) return "";
    const timestamp = Number((value >> 22n) + SNOWFLAKE_EPOCH_MS);
    if (timestamp > now + 5 * 60_000) return "";
    return new Date(timestamp).toISOString();
  }

  function readTimelinePost(article, now = Date.now()) {
    if (isNewArticle(article)) {
      const fields = getNewPostFields(article);
      const isTibo = fields.authorHandle?.toLowerCase() === "@thsottiaux";
      const time = fields.link?.querySelector("time[datetime]");
      const datetime = time
        ? (time.getAttribute("datetime") || "")
        : resolveSnowflakeTimestamp(fields.tweetId, now);
      const discovery = discoverNewBody(article);
      return {
        tweetId: isTibo ? fields.tweetId : null,
        datetime,
        hasTime: Boolean(fields.link),
        hasText: Boolean(discovery.body),
        bodyDiscovery: discovery.status,
      };
    }
    const time = article.querySelector("time");
    const link = time?.closest('a[href*="/status/"]');
    const status = extractQuoteTweetUrl(link?.getAttribute("href"));
    return {
      tweetId: status?.handle.toLowerCase() === "@thsottiaux" ? status.url.split("/status/")[1] : null,
      datetime: time?.getAttribute("datetime") || "",
      hasTime: Boolean(time),
      hasText: Boolean(article.querySelector('div[data-testid="tweetText"]')),
      bodyDiscovery: article.querySelector('div[data-testid="tweetText"]') ? "legacy" : "legacy_missing",
    };
  }

  function getReplyMarker(article) {
    if (!article || typeof article.querySelector !== "function") return null;
    const selectors = [
      '[data-testid="socialContext"]',
      '[data-testid="replyContext"]',
      '[aria-label*="Replying to"]',
      '[aria-label*="返信先"]',
      '[aria-label*="回复给"]',
    ];

    for (const selector of selectors) {
      const marker = article.querySelector(selector);
      if (!marker) continue;
      const markerText = `${marker.innerText || ""} ${marker.getAttribute?.("aria-label") || ""}`;
      if (/replying to|返信先|回复给/i.test(markerText)) return marker;
    }
    return null;
  }

  function extractHandleFromHref(href) {
    if (typeof href !== "string" || href.length === 0) return null;
    try {
      const url = new URL(href, "https://x.com");
      const pathname = url.pathname.replace(/^\/+|\/+$/g, "");
      if (!/^[A-Za-z0-9_]{1,15}$/.test(pathname)) return null;
      return `@${pathname}`;
    } catch {
      return null;
    }
  }

  function extractQuoteTweetUrl(href) {
    if (typeof href !== "string" || href.length === 0) return null;
    try {
      const url = new URL(href, "https://x.com");
      if (url.protocol !== "https:" || !/^(x|twitter)\.com$/i.test(url.hostname)
        || url.username || url.password || url.port) return null;
      const match = url.pathname.match(/^\/([A-Za-z0-9_]{1,15})\/status\/(\d+)\/?$/i);
      if (!match) return null;
      return {
        url: `https://${url.hostname.toLowerCase()}/${match[1]}/status/${match[2]}`,
        handle: `@${match[1]}`,
      };
    } catch {
      return null;
    }
  }

  function getQuoteMarker(article) {
    if (!article || typeof article.querySelector !== "function") return null;
    const selectors = [
      '[data-testid="quoteTweet"]',
      '[data-testid="quotedTweet"]',
      '[data-testid="quote"]',
      '[aria-label*="Quoted"]',
      '[aria-label*="引用"]',
    ];

    for (const selector of selectors) {
      const marker = article.querySelector(selector);
      if (marker) return marker;
    }
    return null;
  }

  function extractQuoteMetadata(article) {
    if (isNewArticle(article)) {
      const frames = newOwnElements(article, NEW_QUOTE);
      if (frames.length !== 1) return emptyQuoteMetadata();
      const frame = frames[0];
      const parsed = extractQuoteTweetUrl(frame.getAttribute("data-href"));
      const quotedBodies = Array.from(frame.querySelectorAll(`article ${NEW_BODY}`))
        .filter((el) => el.closest(NEW_QUOTE) === frame && el.closest("article") !== article);
      return {
        isQuote: true,
        quoteContextText: quotedBodies.length === 1 ? (quotedBodies[0].innerText.trim().slice(0, 1000) || null) : null,
        quoteTweetUrl: parsed?.url ?? null,
        quoteAuthorHandle: parsed?.handle ?? null,
      };
    }
    const marker = getQuoteMarker(article);
    if (!marker) {
      return {
        isQuote: false,
        quoteContextText: null,
        quoteTweetUrl: null,
        quoteAuthorHandle: null,
      };
    }

    const links = typeof marker.querySelectorAll === "function"
      ? Array.from(marker.querySelectorAll('a[href*="/status/"]'))
      : [];
    let quoteTweetUrl = null;
    let quoteAuthorHandle = null;
    for (const link of links) {
      const parsed = extractQuoteTweetUrl(link.getAttribute?.("href"));
      if (!parsed) continue;
      quoteTweetUrl = parsed.url;
      quoteAuthorHandle = parsed.handle;
      break;
    }

    const textElement = marker.querySelector?.('[data-testid="tweetText"]');
    const quoteContextText = String(textElement?.innerText || "").trim().slice(0, 1000) || null;

    return {
      isQuote: true,
      quoteContextText,
      quoteTweetUrl,
      quoteAuthorHandle,
    };
  }

  function emptyQuoteMetadata() {
    return {
      isQuote: false,
      quoteContextText: null,
      quoteTweetUrl: null,
      quoteAuthorHandle: null,
    };
  }

  function getElementChildren(element) {
    return element?.children ? Array.from(element.children) : [];
  }

  function hasStableTweetContent(element) {
    if (!element || typeof element.querySelector !== "function") return false;
    return Boolean(
      element.querySelector('[data-testid="User-Name"]')
      || element.querySelector('[data-testid="tweetText"]')
      || element.querySelector("time")
      || element.querySelector('a[href*="/status/"]'),
    );
  }

  function isEmptyThreadStructure(element) {
    if (!element) return false;
    if (String(element.innerText || "").trim()) return false;
    if (typeof element.querySelector !== "function") return false;
    return !(
      element.querySelector('[data-testid="User-Name"]')
      || element.querySelector('[data-testid="tweetText"]')
      || element.querySelector('[data-testid="Tweet-User-Avatar"]')
      || element.querySelector("time")
      || element.querySelector("a")
      || element.querySelector("button")
      || element.querySelector("img")
      || element.querySelector("svg")
    );
  }

  // X has no stable connector test id; use the stable avatar/content rows around it instead.
  function findAvatarLayout(article) {
    if (!article || typeof article.querySelector !== "function") return null;
    const avatar = article.querySelector('[data-testid="Tweet-User-Avatar"]');
    if (!avatar) return null;

    let current = avatar;
    while (current && current.parentElement && current.parentElement !== article) {
      const parent = current.parentElement;
      const children = getElementChildren(parent);
      const avatarColumn = children.find((child) => (
        child === current
        || (typeof child.contains === "function" && child.contains(avatar))
      ));
      const contentColumn = children.find((child) => (
        child !== avatarColumn && hasStableTweetContent(child)
      ));

      if (avatarColumn && contentColumn) {
        return { bodyRow: parent, avatarColumn };
      }
      current = parent;
    }
    return null;
  }

  function hasIncomingThreadConnector(article) {
    const layout = findAvatarLayout(article);
    if (!layout) return false;
    const parent = layout.bodyRow?.parentElement;
    const rows = getElementChildren(parent);
    if (rows.length < 2 || rows.indexOf(layout.bodyRow) !== 1) return false;
    const precedingRow = rows[0];
    const candidates = [precedingRow, ...getElementChildren(precedingRow)];
    return candidates.some((candidate) => {
      const connectorChildren = getElementChildren(candidate);
      return connectorChildren.length >= 2 && connectorChildren.every(isEmptyThreadStructure);
    });
  }

  function hasOutgoingThreadConnector(article) {
    const layout = findAvatarLayout(article);
    if (!layout) return false;
    const avatarChildren = getElementChildren(layout.avatarColumn);
    return avatarChildren.length >= 2 && avatarChildren.slice(1).some(isEmptyThreadStructure);
  }

  const READ_MORE_LABEL_PATTERN = /^(?:show more|続きを読む|もっと見る|展开全文|显示更多)$/i;

  function getOwnedElements(article, selector) {
    if (!article || typeof article.querySelectorAll !== "function") return [];
    return Array.from(article.querySelectorAll(selector)).filter((element) => {
      const owner = element.closest?.('article[data-testid="tweet"]');
      return !owner || owner === article;
    });
  }

  function isTweetTextExpandControl(element) {
    if (!element) return false;

    const testId = String(element.getAttribute?.("data-testid") || "");
    if (/tweet.*text.*show.*more|show.*more.*tweet.*text/i.test(testId)) return true;

    const role = String(element.getAttribute?.("role") || "").toLowerCase();
    const tagName = String(element.tagName || "").toUpperCase();
    if (role !== "button" && tagName !== "BUTTON") return false;

    // Generic localized labels are ambiguous on X. Only treat them as text
    // expansion controls when they are inside the tweet text itself.
    if (!element.closest?.('[data-testid="tweetText"]')) return false;

    return [
      element.getAttribute?.("aria-label"),
      element.innerText,
      element.textContent,
    ].some((value) => READ_MORE_LABEL_PATTERN.test(String(value || "").trim().replace(/\s+/g, " ")));
  }

  function findTweetTextExpandControl(article) {
    const controls = getOwnedElements(
      article,
      '[data-testid="tweet-text-show-more"], [role="button"], button',
    );
    return controls.find(isTweetTextExpandControl) || null;
  }

  function getTweetTextState(article) {
    if (isNewArticle(article)) {
      const discovery = discoverNewBody(article);
      const body = discovery.body;
      const control = Array.from(body?.querySelectorAll('button, [role="button"]') || []).find((el) =>
        READ_MORE_LABEL_PATTERN.test(String(el.innerText || el.getAttribute("aria-label") || "").trim()));
      return {
        text: discovery.status === "background_streamed" ? getStreamedBodyText(body) : String(body?.innerText || ""),
        needsExpansion: Boolean(control),
        expandControl: control || null,
      };
    }
    let textElement = getOwnedElements(article, '[data-testid="tweetText"]')[0] || null;
    if (!textElement && typeof article?.querySelector === "function") {
      const candidate = article.querySelector('[data-testid="tweetText"]');
      const owner = candidate?.closest?.('article[data-testid="tweet"]');
      if (!owner || owner === article) textElement = candidate;
    }
    const text = String(textElement?.innerText || "");
    const expandControl = findTweetTextExpandControl(article);

    return {
      text,
      needsExpansion: Boolean(expandControl),
      expandControl,
    };
  }

  function getDisplayedAuthorHandle(article) {
    if (isNewArticle(article)) return getNewPostFields(article).authorHandle || null;
    if (!article || typeof article.querySelectorAll !== "function") return null;
    const userNames = getOwnedElements(article, '[data-testid="User-Name"]');
    const handles = [];
    for (const userName of userNames) {
      const profileLinks = userName.querySelectorAll?.("a[href]") || [];
      for (const link of Array.from(profileLinks)) {
        const handle = extractHandleFromHref(link.getAttribute?.("href"));
        const normalized = handle ? (handle.startsWith("@") ? handle : `@${handle}`) : null;
        if (handle && !handles.some((existing) => existing.toLowerCase() === normalized.toLowerCase())) handles.push(normalized);
      }
    }
    return handles.length === 1 ? handles[0] : null;
  }

  function getTweetIdentity(article) {
    if (isNewArticle(article)) {
      const { tweetId, tweetUrl, authorHandle } = getNewPostFields(article);
      return tweetId ? { tweetId, tweetUrl, authorHandle } : null;
    }
    if (!article || typeof article.querySelectorAll !== "function") return null;
    const authorHandle = getDisplayedAuthorHandle(article);
    if (!authorHandle) return null;

    const candidates = new Map();
    for (const link of getOwnedElements(article, 'a[href*="/status/"]')) {
      // The canonical status permalink is the time anchor in the author row.
      // Body links, media links, and quote-card links are not identity evidence.
      const userName = link.closest?.('[data-testid="User-Name"]');
      if (!userName || !link.querySelector?.("time")) continue;
      const parsed = extractQuoteTweetUrl(link.getAttribute?.("href"));
      if (!parsed || parsed.handle.toLowerCase() !== authorHandle.toLowerCase()) continue;
      candidates.set(`${parsed.handle.toLowerCase()}:${parsed.url.split("/status/")[1]}`, {
        tweetId: parsed.url.split("/status/")[1],
        tweetUrl: parsed.url,
        authorHandle,
      });
    }
    return candidates.size === 1 ? Array.from(candidates.values())[0] : null;
  }

  function getTweetId(article) {
    return getTweetIdentity(article)?.tweetId || null;
  }

  function getOwnTweetTextState(article) {
    const state = getTweetTextState(article);
    const text = state.text.trim();
    if (state.needsExpansion) {
      return {
        state: "needs_expansion",
        text: null,
        expandControl: state.expandControl,
      };
    }
    if (!text) {
      return {
        state: "incomplete",
        text: null,
        expandControl: null,
      };
    }
    return {
      state: "ready",
      text: text.slice(0, 1000),
      expandControl: null,
    };
  }

  function getOwnTweetText(article) {
    return getOwnTweetTextState(article).text;
  }

  function getReplyParentContext(parentArticle) {
    const parentText = getOwnTweetTextState(parentArticle);
    const parentTweetId = getTweetId(parentArticle);
    const parentHandle = getParentHandle(parentArticle);
    const mayExpandParent = parentHandle?.toLowerCase() === "@thsottiaux";

    if (parentText.state === "ready") {
      return {
        ready: true,
        text: parentText.text,
      };
    }

    return {
      ready: false,
      needsRetry: true,
      // Third-party context is best-effort. Do not expand a large foreign post
      // just to delay saving the verified reply itself.
      needsExpansion: parentText.state === "needs_expansion" && mayExpandParent,
      replyContextExpandControl: mayExpandParent ? parentText.expandControl : null,
      replyContextExpansionKey: parentTweetId || "unknown",
      replyContextState: parentText.state,
    };
  }

  function getParentHandle(article) {
    return getDisplayedAuthorHandle(article);
  }

  function resolveSiblingReplyMetadata(article) {
    if (!hasIncomingThreadConnector(article)) return null;

    const cell = article.closest?.('[data-testid="cellInnerDiv"]');
    const previousCell = cell?.previousElementSibling;
    if (!previousCell || previousCell.getAttribute?.("data-testid") !== "cellInnerDiv") {
      return { needsRetry: true };
    }

    const parentArticle = previousCell.querySelector?.('article[data-testid="tweet"]');
    if (!parentArticle) return { needsRetry: true };
    if (!hasOutgoingThreadConnector(parentArticle)) return { needsRetry: true };

    const parentContext = getReplyParentContext(parentArticle);
    if (!parentContext.ready) {
      return {
        isReply: true,
        replyToHandles: [getParentHandle(parentArticle)].filter(Boolean),
        replyContextText: null,
        needsRetry: parentContext.needsRetry,
        needsExpansion: parentContext.needsExpansion,
        replyContextExpandControl: parentContext.replyContextExpandControl,
        replyContextExpansionKey: parentContext.replyContextExpansionKey,
        replyContextState: parentContext.replyContextState,
      };
    }

    const parentIdentity = getTweetIdentity(parentArticle);
    return {
      isReply: true,
      replyToHandles: [getParentHandle(parentArticle)].filter(Boolean),
      replyContextText: parentContext.text,
      ...(parentIdentity ? {
        replyParentTweetId: parentIdentity.tweetId,
        replyParentTweetUrl: parentIdentity.tweetUrl,
      } : {}),
    };
  }

  function resolveGroupedNewReply(article) {
    // The new Replies feed renders a thread as two ordered post entries in
    // one virtualized list row. Never infer relationships across rows.
    const entrySelector = 'div[role="article"][data-navigation-stop][data-href]';
    const replyEntry = article.parentElement;
    if (!replyEntry?.matches(entrySelector)) return null;
    const group = replyEntry.parentElement;
    const row = group?.parentElement;
    if (!row?.matches("li[data-index]") || row.children.length !== 1) return null;
    const entries = getElementChildren(group);
    if (entries.length !== 2 || entries[1] !== replyEntry) return null;
    const parentEntry = entries[0];
    if (!parentEntry.matches(entrySelector)) return null;
    const cards = entries.map((entry) => getElementChildren(entry).filter(isNewArticle));
    if (cards.some((matches) => matches.length !== 1) || cards[1][0] !== article) return null;
    const parentArticle = cards[0][0];
    const parent = getTweetIdentity(parentArticle);
    const reply = getTweetIdentity(article);
    if (!parent || !reply || !/^\d{17,19}$/.test(parent.tweetId) || !/^\d{17,19}$/.test(reply.tweetId)
        || BigInt(parent.tweetId) >= BigInt(reply.tweetId)
        || extractQuoteTweetUrl(parentEntry.getAttribute("data-href"))?.url !== parent.tweetUrl
        || extractQuoteTweetUrl(replyEntry.getAttribute("data-href"))?.url !== reply.tweetUrl) return null;

    const context = getReplyParentContext(parentArticle);
    return {
      isReply: true,
      replyToHandles: [parent.authorHandle],
      replyParentTweetId: parent.tweetId,
      replyParentTweetUrl: parent.tweetUrl,
      replyContextText: context.ready ? context.text : null,
      ...(!context.ready ? {
        needsRetry: true,
        needsExpansion: context.needsExpansion,
        replyContextExpandControl: context.replyContextExpandControl,
        replyContextExpansionKey: context.replyContextExpansionKey,
        replyContextState: context.replyContextState,
      } : {}),
    };
  }

  function extractReplyMetadata(article, options = {}) {
    let quoteMetadata;
    try {
      quoteMetadata = extractQuoteMetadata(article);
    } catch {
      // Quote cards are optional; a changing X DOM must not stop the scan.
      quoteMetadata = emptyQuoteMetadata();
    }
    const marker = getReplyMarker(article);
    if (!marker) {
      if (isNewArticle(article) && options?.sourceTimeline === "with_replies") {
        const groupedReply = resolveGroupedNewReply(article);
        if (groupedReply) return { ...groupedReply, ...quoteMetadata };
        // The new Replies feed mixes standalone posts and replies. Until X
        // supplies a verified relationship, let the profile feed handle
        // standalone posts, rather than emitting an unverified top-level notice.
        return { isReply: false, needsRetry: true, ...quoteMetadata };
      }
      const sourceTimeline = typeof options === "string" ? options : options?.sourceTimeline;
      if (sourceTimeline === "with_replies" || sourceTimeline === "profile") {
        const siblingMetadata = resolveSiblingReplyMetadata(article);
        if (siblingMetadata?.needsRetry) {
          return {
            isReply: siblingMetadata.isReply === true,
            replyToHandles: Array.isArray(siblingMetadata.replyToHandles)
              ? siblingMetadata.replyToHandles
              : [],
            replyContextText: null,
            needsRetry: true,
            ...(siblingMetadata.isReply
              ? {
                  needsExpansion: siblingMetadata.needsExpansion === true,
                  replyContextExpandControl: siblingMetadata.replyContextExpandControl,
                  replyContextExpansionKey: siblingMetadata.replyContextExpansionKey,
                  replyContextState: siblingMetadata.replyContextState,
                }
              : {}),
            ...quoteMetadata,
          };
        }
        if (siblingMetadata?.isReply) {
          return {
            ...siblingMetadata,
            ...quoteMetadata,
          };
        }
      }
      return {
        isReply: false,
        replyToHandles: [],
        replyContextText: null,
        ...quoteMetadata,
      };
    }

    const handles = [];
    const links = typeof marker.querySelectorAll === "function"
      ? Array.from(marker.querySelectorAll("a[href]"))
      : [];
    for (const link of links) {
      const handle = extractHandleFromHref(link.getAttribute?.("href"));
      if (handle && !handles.includes(handle)) handles.push(handle);
      if (handles.length >= 20) break;
    }

    if (handles.length === 0) {
      const textHandles = String(marker.innerText || "").match(/@[A-Za-z0-9_]{1,15}/g) || [];
      for (const handle of textHandles) {
        if (!handles.includes(handle)) handles.push(handle);
        if (handles.length >= 20) break;
      }
    }

    let replyContextText = null;
    let pendingParentContext = null;
    const nestedArticles = typeof article.querySelectorAll === "function"
      ? Array.from(article.querySelectorAll('article[data-testid="tweet"]'))
      : [];
    for (const nestedArticle of nestedArticles) {
      const parentContext = getReplyParentContext(nestedArticle);
      if (parentContext.ready) {
        replyContextText = parentContext.text;
        break;
      }
      if (parentContext.needsExpansion) pendingParentContext = parentContext;
      else if (!pendingParentContext && parentContext.needsRetry) pendingParentContext = parentContext;
    }

    if (replyContextText === null && pendingParentContext) {
      return {
        isReply: true,
        replyToHandles: handles,
        replyContextText: null,
        needsRetry: true,
        needsExpansion: pendingParentContext.needsExpansion,
        replyContextExpandControl: pendingParentContext.replyContextExpandControl,
        replyContextExpansionKey: pendingParentContext.replyContextExpansionKey,
        replyContextState: pendingParentContext.replyContextState,
        ...quoteMetadata,
      };
    }

    return {
      isReply: true,
      replyToHandles: handles,
      replyContextText,
      ...quoteMetadata,
    };
  }

  function createBoundedReplyRecoveryController(options = {}) {
    const maxMoves = Number.isFinite(options.maxMoves) ? Math.max(1, Math.floor(options.maxMoves)) : 4;
    const maxElapsedMs = Number.isFinite(options.maxElapsedMs) ? Math.max(1, options.maxElapsedMs) : 10_000;
    const cooldownMs = Number.isFinite(options.cooldownMs) ? Math.max(1, options.cooldownMs) : 60_000;
    const viewportRatio = Number.isFinite(options.viewportRatio) ? Math.min(1, Math.max(0.1, options.viewportRatio)) : 0.75;
    const maxScrollViewportHeights = Number.isFinite(options.maxScrollViewportHeights)
      ? Math.max(1, Math.min(8, options.maxScrollViewportHeights))
      : 4;
    const initialState = options.initialState && typeof options.initialState === "object"
      ? options.initialState
      : {};

    let attemptUrl = typeof initialState.attemptUrl === "string" ? initialState.attemptUrl : null;
    let startedAt = Number.isFinite(initialState.startedAt) ? initialState.startedAt : null;
    let lastAttemptAt = Number.isFinite(initialState.lastAttemptAt)
      ? initialState.lastAttemptAt
      : Number.NEGATIVE_INFINITY;
    let moveCount = Math.min(maxMoves, Math.max(0, Math.floor(Number(initialState.moveCount) || 0)));
    let totalScrollPixels = Math.max(0, Math.min(100_000, Math.floor(Number(initialState.totalScrollPixels) || 0)));
    let maxScrollPixels = Math.max(0, Math.min(100_000, Math.floor(Number(initialState.maxScrollPixels) || 0)));
    let inFlight = false;
    const allowedStatuses = new Set([
      "not_attempted",
      "attempting",
      "in_progress",
      "target_found",
      "target_not_visible",
      "cooldown",
      "user_interrupted",
      "navigation_interrupted",
      "scroll_failed",
    ]);
    let status = allowedStatuses.has(initialState.status) ? initialState.status : "not_attempted";
    let blockedStatus = ["target_not_visible", "user_interrupted", "navigation_interrupted"].includes(initialState.blockedStatus)
      ? initialState.blockedStatus
      : null;

    function finish(statusValue, now) {
      inFlight = false;
      status = statusValue;
      lastAttemptAt = Number.isFinite(now) ? now : Date.now();
      startedAt = null;
      attemptUrl = null;
      return { action: "none", status: statusValue, moveCount };
    }

    return {
      consider(input = {}) {
        const now = Number.isFinite(input.now) ? input.now : Date.now();
        const currentUrl = typeof input.currentUrl === "string" ? input.currentUrl : "";

        if (input.targetFound === true) {
          return finish("target_found", now);
        }
        if (blockedStatus) return { action: "none", status: blockedStatus, moveCount };
        if (input.userIntervened === true) {
          blockedStatus = "user_interrupted";
          return finish(blockedStatus, now);
        }
        if (attemptUrl && currentUrl !== attemptUrl) {
          blockedStatus = "navigation_interrupted";
          return finish(blockedStatus, now);
        }
        if (input.sourceTimeline !== "with_replies") {
          return { action: "none", status: "not_attempted", moveCount: 0 };
        }

        if (!attemptUrl) {
          if (input.eligible !== true) {
            return { action: "none", status, moveCount: 0 };
          }
          if (!maxScrollPixels) {
            const height = Number.isFinite(input.viewportHeight) ? Math.max(0, input.viewportHeight) : 0;
            maxScrollPixels = Math.max(1, Math.round(height * maxScrollViewportHeights));
          }
          if (moveCount >= maxMoves || totalScrollPixels >= maxScrollPixels) {
            blockedStatus = "target_not_visible";
            return finish(blockedStatus, now);
          }
          if (now - lastAttemptAt < cooldownMs) {
            status = "cooldown";
            return { action: "none", status, moveCount };
          }
          attemptUrl = currentUrl;
          startedAt = now;
          status = "attempting";
        }

        if (inFlight) return { action: "none", status: "in_progress", moveCount };
        if (now - startedAt >= maxElapsedMs || moveCount >= maxMoves) {
          if (moveCount >= maxMoves || totalScrollPixels >= maxScrollPixels) {
            blockedStatus = "target_not_visible";
          }
          return finish("target_not_visible", now);
        }

        const height = Number.isFinite(input.viewportHeight) ? Math.max(0, input.viewportHeight) : 0;
        const remainingScrollPixels = Math.max(0, maxScrollPixels - totalScrollPixels);
        if (remainingScrollPixels === 0) {
          blockedStatus = "target_not_visible";
          return finish(blockedStatus, now);
        }
        const requestedScrollPixels = Number.isFinite(input.desiredScrollPixels) && input.desiredScrollPixels > 0
          ? Math.ceil(input.desiredScrollPixels)
          : Math.max(1, Math.round(height * viewportRatio));
        const scrollPixels = Math.min(requestedScrollPixels, remainingScrollPixels);
        moveCount += 1;
        totalScrollPixels += scrollPixels;
        inFlight = true;
        return {
          action: "scroll",
          status: "attempting",
          move: moveCount,
          moveCount,
          scrollPixels,
        };
      },

      finishMove() {
        if (attemptUrl) inFlight = false;
      },

      failMove(nowValue) {
        return finish("scroll_failed", Number.isFinite(nowValue) ? nowValue : Date.now());
      },

      interruptForNavigation(currentUrl, nowValue) {
        if (blockedStatus) return { action: "none", status: blockedStatus, moveCount };
        if (!attemptUrl || currentUrl === attemptUrl) return null;
        blockedStatus = "navigation_interrupted";
        return finish(blockedStatus, Number.isFinite(nowValue) ? nowValue : Date.now());
      },

      snapshot() {
        return {
          status,
          moveCount,
          maxMoves,
          totalScrollPixels,
          maxScrollPixels,
          attemptUrl,
          startedAt: Number.isFinite(startedAt) ? startedAt : null,
          lastAttemptAt: Number.isFinite(lastAttemptAt) ? lastAttemptAt : null,
          blockedStatus,
        };
      },
    };
  }

  function findRecoverableReplyParent(articles, options = {}) {
    if (options.sourceTimeline !== "with_replies" || options.targetFound === true) return false;
    const viewportHeight = Number.isFinite(options.viewportHeight) ? Math.max(0, options.viewportHeight) : 0;
    if (viewportHeight <= 0) return null;
    const viewportRatio = Number.isFinite(options.viewportRatio)
      ? Math.min(1, Math.max(0.5, options.viewportRatio))
      : 0.8;
    const targetHandle = String(options.targetHandle || "@thsottiaux").trim().replace(/^@?/, "@").toLowerCase();
    const list = Array.isArray(articles) ? articles : [];

    return list.find((article) => {
      const identity = getTweetIdentity(article);
      if (!identity || identity.authorHandle.toLowerCase() === targetHandle) return false;
      if (!hasOutgoingThreadConnector(article)) return false;
      const rect = article.getBoundingClientRect?.();
      const height = Number(rect?.height);
      const top = Number(rect?.top);
      const bottom = Number(rect?.bottom);
      return Number.isFinite(height)
        && height >= viewportHeight * viewportRatio
        && Number.isFinite(top)
        && Number.isFinite(bottom)
        && bottom > 0
        && top < viewportHeight;
    }) || null;
  }

  function shouldRecoverMissingReplyTarget(articles, options = {}) {
    return Boolean(findRecoverableReplyParent(articles, options));
  }

  function getReplyRecoveryScrollPixels(articles, options = {}) {
    const article = findRecoverableReplyParent(articles, options);
    if (!article) return 0;
    const viewportHeight = Math.max(0, Number(options.viewportHeight) || 0);
    const bottom = Number(article.getBoundingClientRect?.().bottom);
    if (!Number.isFinite(bottom) || viewportHeight <= 0) return 0;
    return Math.max(1, Math.ceil(bottom - viewportHeight * 0.5));
  }

  global.TiboMonitorScan = {
    getTimelineArticles,
    readTimelinePost,
    isNewArticle,
    selectNewestParsedTweet,
    getTimelineSource,
    isTiboStatusUrl,
    shouldRestoreMonitoredTimeline,
    createTimelineRestoreGate,
    createBoundedReplyRecoveryController,
    shouldRecoverMissingReplyTarget,
    getReplyRecoveryScrollPixels,
    getDocumentTypeDeclaration,
    captureRawDomToDownload,
    getTweetTextState,
    extractReplyMetadata,
    extractQuoteMetadata,
  };
})(typeof globalThis !== "undefined" ? globalThis : this);
