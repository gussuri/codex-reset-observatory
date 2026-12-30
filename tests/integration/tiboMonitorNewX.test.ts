import assert from "node:assert/strict";
import { chromium } from "@playwright/test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";

const monitorSource = readFileSync("extension/tibo-monitor/scan-utils.js", "utf8");
const notice = "2134162240869916889";
const completion = "2134413765903069224";

function post(handle: string, id: string, body: string, extra = "") {
  return `<article role="none"><div><div data-post-avatar="true"></div><div>
    <div><div class="@container/post">
      <div class="x-middot-group">
        <a href="/${handle}"><span dir="ltr">@${handle}</span></a>
        <a data-base-ui-tooltip-trigger href="/${handle}/status/${id}">1 hour</a>
      </div><button aria-label="More">More</button>
    </div>${body}</div>${extra}<div data-engagement-action="reply"></div></div></div></article>`;
}

function groupedReply(parent: string, child: string) {
  return `<li data-index="0"><div class="flex flex-col">${parent}${child}</div></li>`;
}

function entry(handle: string, id: string, body: string) {
  return `<div role="article" data-navigation-stop data-href="/${handle}/status/${id}">${post(handle, id, body)}</div>`;
}

test("new X layout isolates visible authors, status identity, body and quote; old layout stays supported", async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    const quote = `<div data-slot="embedded-tweet-frame" data-href="/thsottiaux/status/${notice}" role="link">
      <a aria-hidden="true" href="/thsottiaux/status/${notice}"></a>
      <article><div dir="auto" lang="en">Reset landing tomorrow.</div></article>
    </div>`;
    await page.setContent(`<main>
      ${post("thsottiaux", completion, '<div dir="auto" lang="en">Back to 100%.<br>What will you do this weekend?</div>', quote)}
      ${post("someone", "2134413765903069225", '<div dir="auto" lang="en">Foreign post</div>', quote)}
      ${post("thsottiaux", notice, '<div dir="auto" lang="en">Long text…<button>Show more</button></div>')}
      ${post("thsottiaux", "12345", '<div dir="auto" lang="en">Unknown date</div>')}
      ${post("thsottiaux", "2134413765903069226", '', quote)}
      ${post("thsottiaux", "2134413765903069227", '<div dir="auto" lang="en" hidden>Not displayed</div>')}
      <article data-testid="tweet">
        <div data-testid="User-Name"><a href="/thsottiaux"><span>@thsottiaux</span></a><a href="/thsottiaux/status/123"><time datetime="2026-12-20T00:00:00Z"></time></a></div>
        <div data-testid="tweetText">Legacy text</div>
      </article>
    </main>`);
    await page.addScriptTag({ content: monitorSource });
    const got = await page.evaluate(() => {
      const { TiboMonitorScan: scan } = window as typeof window & {
        TiboMonitorScan: {
          getTimelineArticles(root: Document): Element[];
          getTweetTextState(article: Element): { text: string; needsExpansion: boolean };
          readTimelinePost(article: Element, now: number): { tweetId: string | null; datetime: string };
          extractQuoteMetadata(article: Element): { quoteTweetUrl: string | null };
        };
      };
      return scan.getTimelineArticles(document).map((article) => {
        const state = scan.getTweetTextState(article);
        const fields = scan.readTimelinePost(article, Date.parse("2026-12-20T00:30:00.000Z"));
        return { id: fields.tweetId, date: fields.datetime, text: state.text, expanded: state.needsExpansion, quote: scan.extractQuoteMetadata(article).quoteTweetUrl };
      });
    });
    assert.equal(got.length, 7);
    assert.deepEqual(got[0], {
      id: completion, date: "2026-12-19T22:21:11.938Z",
      text: "Back to 100%.\nWhat will you do this weekend?", expanded: false,
      quote: `https://x.com/thsottiaux/status/${notice}`,
    });
    assert.equal(got[1].id, null);
    assert.equal(got[2].expanded, true);
    assert.equal(got[3].date, "");
    assert.equal(got[4].text, "");
    assert.equal(got[5].text, "");
    assert.equal(got[6].id, "123");
    assert.equal(got[6].date, "2026-12-20T00:00:00Z");
    assert.equal(got[6].text, "Legacy text");

    const replyMetadata = await page.evaluate(() => {
      const { TiboMonitorScan: scan } = window as typeof window & {
        TiboMonitorScan: {
          getTimelineArticles(root: Document): Element[];
          extractReplyMetadata(article: Element, options: { sourceTimeline: string }): {
            isReply: boolean; needsRetry?: boolean; replyToHandles: string[];
          };
        };
      };
      const [plain, marked] = scan.getTimelineArticles(document);
      const before = scan.extractReplyMetadata(plain, { sourceTimeline: "with_replies" });
      const marker = document.createElement("div");
      marker.setAttribute("aria-label", "Replying to");
      const author = document.createElement("a");
      author.href = "/parent";
      author.textContent = "@parent";
      marker.append(author);
      marked.prepend(marker);
      const after = scan.extractReplyMetadata(marked, { sourceTimeline: "with_replies" });
      return { held: before.needsRetry, isReply: after.isReply, handles: after.replyToHandles };
    });
    assert.deepEqual(replyMetadata, { held: true, isReply: true, handles: ["@parent"] });
  } finally {
    await browser.close();
  }
});

test("unpacked extension sends a new-layout post and a grouped reply through the real service worker", async () => {
  const path = resolve("extension/tibo-monitor");
  const profile = mkdtempSync(join(tmpdir(), "tibo-fixture-chrome-"));
  const context = await chromium.launchPersistentContext(profile, {
    channel: "chromium",
    headless: true,
    args: [`--disable-extensions-except=${path}`, `--load-extension=${path}`],
  });
  try {
    const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
    await worker.evaluate(async () => {
      type TestWorker = {
        chrome: { storage: { local: { set(values: Record<string, string>): Promise<void> } } };
        sends: { url: string; payload: Record<string, unknown> }[];
      };
      const root = globalThis as typeof globalThis & TestWorker;
      root.sends = [];
      root.fetch = async (resource, init) => {
        root.sends.push({ url: String(resource), payload: JSON.parse(String(init?.body || "{}")) });
        return new Response('{"ok":true}', { status: 200, headers: { "content-type": "application/json" } });
      };
      await root.chrome.storage.local.set({ webhook_secret: "fixture-token", observatory_domain: "https://codex.gussuriworks.com" });
    });
    await context.route("**/*", async (route) => {
      const uri = new URL(route.request().url());
      if (uri.origin !== "https://x.com") return route.abort();
      const html = uri.pathname === "/thsottiaux"
        ? post("thsottiaux", completion, '<div class="post-body-wrapper"><div dir="auto" lang="en">Fixture primary post</div></div>')
          + post("someone", "2134413765903069227", '<div dir="auto" lang="en">Must not send</div>')
        : '<ul>' + groupedReply(
            entry("someone", "2134413765903069222", '<div dir="auto" lang="en">Fixture parent</div>'),
            entry("thsottiaux", "2134413765903069225", '<div class="post-body-wrapper"><span dir="auto" lang="en">Fixture reply</span></div>'),
          ) + '<li data-index="1"><div class="flex flex-col">'
          + entry("thsottiaux", "2134413765903069226", '<div dir="auto" lang="en">Unknown relation</div>')
          + '</div></li></ul>';
      await route.fulfill({ contentType: "text/html", body: `<!doctype html><main>${html}</main>` });
    });
    const posts = await context.newPage();
    const replies = await context.newPage();
    await Promise.all([posts.goto("https://x.com/thsottiaux"), replies.goto("https://x.com/thsottiaux/with_replies")]);
    const readSent = () => worker.evaluate(() => (globalThis as typeof globalThis & {
      sends: { url: string; payload: Record<string, unknown> }[];
    }).sends.filter(({ url }) => url.endsWith("/api/webhook/tibo")).map(({ payload }) => payload));
    let sends = await readSent();
    for (let i = 0; i < 100 && sends.filter((p) => p.sourceTimeline).length < 2; i += 1) {
      await delay(100);
      sends = await readSent();
    }
    assert.deepEqual(sends.filter((p) => p.sourceTimeline).map((p) => [p.tweetId, p.text, p.isReply, p.sourceTimeline, p.replyToHandles]).sort(), [
      [completion, "Fixture primary post", false, "profile", []],
      ["2134413765903069225", "Fixture reply", true, "with_replies", ["@someone"]],
    ]);
    assert.equal(sends.find((p) => p.sourceTimeline === "with_replies")?.replyParentTweetId, "2134413765903069222");
    assert.ok(sends.every((p) => p.tweetId === completion || p.tweetId === "2134413765903069225"));
    assert.equal(sends.find((p) => p.tweetId === completion)?.tweetCreatedAt, "2026-12-19T22:21:11.938Z");
  } finally {
    await context.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 50 });
  }
});

test("new X structural post proof works without a semantic main or role=none", async () => {
  const browser = await chromium.launch({headless: true});
  try {
    const page = await browser.newPage();
    const quote = `<div data-slot="embedded-tweet-frame" data-href="/thsottiaux/status/${notice}" role="link"><article><div dir="auto" lang="en">Quoted reset notice</div></article></div>`;
    await page.setContent(`<div role="main">${post("thsottiaux", completion, '<div dir="auto" lang="en">Reset done.</div>', quote).replace('role="none"','role="article"')}${post("someone", "2134413765903069225", '<div dir="auto" lang="en">Foreign</div>').replace('role="none"','') }<article><p>Not a post</p></article></div>`);
    await page.addScriptTag({content: monitorSource});
    const rows = await page.evaluate(() => {
      const { TiboMonitorScan: scan } = window as typeof window & {TiboMonitorScan: {getTimelineArticles(root: Document): Element[]; readTimelinePost(article: Element, now: number): {tweetId: string | null}; extractQuoteMetadata(article: Element): {quoteTweetUrl: string | null}}};
      return scan.getTimelineArticles(document).map(article => ({id: scan.readTimelinePost(article, Date.parse("2026-12-20T00:30:00.000Z")).tweetId, quote: scan.extractQuoteMetadata(article).quoteTweetUrl}));
    });
    assert.deepEqual(rows, [{id: completion, quote: `https://x.com/thsottiaux/status/${notice}`}, {id: null, quote: null}]);
  } finally {await browser.close();}
});

test("new layout finds only a unique owned body within the header-adjacent wrapper", async () => {
  const browser = await chromium.launch({headless: true});
  try {
    const page = await browser.newPage();
    const quote = '<div data-slot="embedded-tweet-frame"><article><div dir="auto" lang="en">Quoted text</div></article></div>';
    const wrap = (body: string) => '<div class="body-wrapper">' + body + '</div>';
    await page.setContent('<main>' + [
      post("thsottiaux", completion, wrap('<span dir="auto" lang="en">Visible reply</span>')),
      post("thsottiaux", notice, wrap('<div><div dir="auto" lang="en">Wrapped post<br>Second line</div></div>')),
      post("thsottiaux", notice, wrap(quote)),
      post("thsottiaux", notice, wrap('<div dir="auto" lang="en" hidden>Hidden text</div>')),
      post("thsottiaux", notice, wrap('<div dir="auto" lang="en">Candidate one</div><div dir="auto" lang="en">Candidate two</div>')),
      post("thsottiaux", notice, wrap('<div dir="auto" lang="en">Own text</div>' + quote)),
      post("thsottiaux", notice, '<div></div>', '<div dir="auto" lang="en">Unrelated text outside header/body group</div>'),
    ].join("") + '</main>');
    await page.addScriptTag({content: monitorSource});
    const rows = await page.evaluate(() => {
      const {TiboMonitorScan: scan} = window as typeof window & {TiboMonitorScan: {
        getTimelineArticles(root: Document): Element[];
        getTweetTextState(article: Element): {text: string};
        readTimelinePost(article: Element): {hasText: boolean; bodyDiscovery: string};
      }};
      return scan.getTimelineArticles(document).map(article => [
        scan.readTimelinePost(article).hasText, scan.getTweetTextState(article).text, scan.readTimelinePost(article).bodyDiscovery,
      ]);
    });
    assert.deepEqual(rows, [
      [true, "Visible reply", "wrapped"],
      [true, "Wrapped post\nSecond line", "wrapped"],
      [false, "", "no_candidate"],
      [false, "", "hidden_attribute"],
      [false, "", "ambiguous"],
      [true, "Own text", "wrapped"],
      [false, "", "outside"],
    ]);
  } finally { await browser.close(); }
});
test("background tab retains structurally verified text when layout boxes are suppressed", async () => {
  const browser = await chromium.launch({headless:true});
  try {
    const page = await browser.newPage();
    await page.setContent('<main>' + [
      post("thsottiaux", completion, '<div dir="auto" lang="en" data-background-body>Background post</div>'),
      post("thsottiaux", notice, '<div dir="auto" lang="en" hidden>Hidden post</div>'),
      post("thsottiaux", notice, '<div style="display:none"><div dir="auto" lang="en">CSS hidden</div></div>'),
      post("thsottiaux", notice, '<div style="visibility:hidden"><div dir="auto" lang="en">Invisible</div></div>'),
      post("thsottiaux", notice, '<div style="content-visibility:hidden"><div dir="auto" lang="en">Content hidden</div></div>'),
    ].join("") + '</main>');
    await page.addScriptTag({content: monitorSource});
    const rows = await page.evaluate(() => {
      const {TiboMonitorScan: scan} = window as typeof window & {TiboMonitorScan: {
        getTimelineArticles(root: Document): Element[];
        getTweetTextState(article: Element): {text: string};
        readTimelinePost(article: Element): {hasText: boolean; bodyDiscovery: string};
      }};
      Object.defineProperty(document, "visibilityState", {value: "hidden", configurable: true});
      for (const node of Array.from(document.querySelectorAll('[dir="auto"][lang]'))) {
        Object.defineProperty(node, "getClientRects", {value: Array.prototype.slice.bind([])});
      }
      return scan.getTimelineArticles(document).map(article => [
        scan.readTimelinePost(article).bodyDiscovery, scan.getTweetTextState(article).text,
      ]);
    });
    assert.deepEqual(rows, [
      ["background", "Background post"],
      ["hidden_attribute", ""], ["hidden_display", ""], ["hidden_visibility", ""], ["hidden_content", ""],
    ]);
  } finally {await browser.close();}
});test("hidden post diagnostics distinguish body-local blockers from a common timeline ancestor", async () => {
  const browser = await chromium.launch({headless:true});
  try {
    const page = await browser.newPage();
    await page.setContent('<main>' + [
      post("thsottiaux", completion, '<div dir="auto" lang="en" hidden>Hidden attribute</div>'),
      post("thsottiaux", notice, '<div aria-hidden="true"><div dir="auto" lang="en">Hidden aria</div></div>'),
      post("thsottiaux", notice, '<div style="display:none"><div dir="auto" lang="en">Hidden display</div></div>'),
      post("thsottiaux", notice, '<div style="visibility:hidden"><div dir="auto" lang="en">Hidden visibility</div></div>'),
      post("thsottiaux", notice, '<div style="content-visibility:hidden"><div dir="auto" lang="en">Hidden content</div></div>'),
      '<section style="visibility:hidden">' + post("thsottiaux", notice, '<div dir="auto" lang="en">Shared visibility</div>') + '</section>',
      '<section aria-hidden="true">' + post("thsottiaux", notice, '<div dir="auto" lang="en">Shared aria</div>') + '</section>',
      '<section style="content-visibility:hidden">' + post("thsottiaux", notice, '<div dir="auto" lang="en">Shared content</div>') + '</section>',
    ].join("") + '</main>');
    await page.addScriptTag({content: monitorSource});
    const rows = await page.evaluate(() => {
      const {TiboMonitorScan: scan} = window as typeof window & {TiboMonitorScan: {
        getTimelineArticles(root: Document): Element[];
        getTweetTextState(article: Element): {text: string};
        readTimelinePost(article: Element): {bodyDiscovery: string};
      }};
      Object.defineProperty(document, "visibilityState", {value: "hidden", configurable: true});
      return scan.getTimelineArticles(document).map(article => [scan.readTimelinePost(article).bodyDiscovery, scan.getTweetTextState(article).text]);
    });
    assert.deepEqual(rows, [
      ["hidden_attribute", ""], ["hidden_aria", ""], ["hidden_display", ""],
      ["hidden_visibility", ""], ["hidden_content", ""], ["hidden_visibility_shared", ""],
      ["hidden_aria_shared", ""], ["hidden_content_shared", ""],
    ]);
  } finally { await browser.close(); }
});

test("background streamed timeline pairs its hidden React segment with the current pending boundary", async () => {
  const browser = await chromium.launch({headless:true});
  try {
    const page = await browser.newPage();
    const url = "https://x.com/thsottiaux/with_replies";
    const valid = entry("thsottiaux", completion, '<div dir="auto" lang="en"><span>First line</span><br><span>Second line</span><span hidden>Do not collect</span></div>');
    const localHidden = entry("thsottiaux", notice, '<div dir="auto" lang="en" hidden>Not displayed</div>');
    const ambiguous = entry("thsottiaux", "2134413765903069225", '<div><div dir="auto" lang="en">A</div><div dir="auto" lang="en">B</div></div>');
    const mismatched = entry("thsottiaux", "2134413765903069226", '<div dir="auto" lang="en">Wrong wrapper</div>').replace('/status/2134413765903069226', '/status/2134413765903069227');
    const html = `<main><section><!--$~--><template id="B:0"></template><!--/$--></section></main><div hidden id="S:0">${valid}${localHidden}${ambiguous}${mismatched}</div><script>window.$RC=()=>{};$RC("B:0","S:0")</script>`;
    await page.route(url, route => route.fulfill({contentType:"text/html", body:html}));
    await page.goto(url);
    await page.addScriptTag({content:monitorSource});
    const result = await page.evaluate(() => {
      const {TiboMonitorScan: scan} = window as typeof window & {TiboMonitorScan: {
        getTimelineArticles(root: Document): Element[];
        getTweetTextState(article: Element): {text:string};
        readTimelinePost(article: Element): {bodyDiscovery:string};
      }};
      const read = [() => scan.getTimelineArticles(document).map(a=>[scan.readTimelinePost(a).bodyDiscovery,scan.getTweetTextState(a).text])][0];
      Object.defineProperty(document,"visibilityState",{value:"hidden",configurable:true});
      const background = read();
      Object.defineProperty(document,"visibilityState",{value:"visible",configurable:true});
      const foreground = read();
      Object.defineProperty(document,"visibilityState",{value:"hidden",configurable:true});
      const boundary = document.getElementById("B:0")!;
      boundary.id = "B:1";
      const wrongBoundary = read();
      boundary.id = "B:0";
      const segment = document.getElementById("S:0")!;
      const duplicate = segment.firstElementChild!.cloneNode(true);
      segment.appendChild(duplicate);
      const duplicateStatus = read();
      duplicate.parentNode!.removeChild(duplicate);
      document.querySelector("main")!.appendChild(segment.firstElementChild!.cloneNode(true));
      const liveTimeline = read();
      return {background,foreground,wrongBoundary,duplicateStatus,liveTimeline};
    });
    assert.deepEqual(result.background[0], ["background_streamed","First line\nSecond line"]);
    assert.equal(result.background[1][1], "");
    assert.equal(result.background[2][1], "");
    assert.equal(result.background[3][1], "");
    assert.ok(result.foreground.every(row=>row[1]===""));
    assert.ok(result.wrongBoundary.every(row=>row[1]===""));
    assert.ok(result.duplicateStatus.every(row=>row[1]===""));
    assert.equal(result.liveTimeline.filter(row=>row[1]==="First line\nSecond line").length,1);
  } finally { await browser.close(); }
});
