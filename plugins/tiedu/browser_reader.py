"""Read a public article in a new isolated Chromium context. No user profiles or login state."""
from __future__ import annotations

import asyncio
import os
from urllib.parse import urlsplit

from reader import HOST, MAX_BYTES, ReaderError, check_status, clean_url, compare_text, decode, extract

STATIC_HOSTS = {HOST, "res.wx.qq.com", "res2.wx.qq.com"}
WAIT_FOR_BODY = """async () => {
  const read = () => {
    const body = document.querySelector('#js_content,.rich_media_content');
    if (!body) return '';
    const media = body.querySelectorAll('img,video,audio,mpvideo,mpvoice').length;
    const text = body.innerText.trim();
    return text || media ? media + ':' + text : '';
  };
  const first = read();
  if (!first) return /环境异常|完成验证后|已被发布者删除|付费后可阅读/.test(document.body?.innerText || '');
  // A cover or an early first paragraph is not evidence that rendering finished.
  for (let i = 0; i < 3; i++) {
    await new Promise(resolve => setTimeout(resolve, 240));
    if (read() !== first) return false;
  }
  return true;
}"""


def static_allowed(url, kind):
    try:
        loc = urlsplit(url)
        return (kind in ("script", "stylesheet") and loc.scheme == "https"
                and loc.netloc.lower() in STATIC_HOSTS and not loc.fragment)
    except ValueError:
        return False


class Guard:
    """Allow one article navigation, plus its public script/style dependencies."""
    def __init__(self, url):
        self.expected = clean_url(url)
        self.error = None
        self.main_fetched = False
        self.response_article = None

    async def route(self, route):
        request = route.request
        doc = request.resource_type == "document"
        main = doc and request.url == self.expected and not self.main_fetched
        if request.method != "GET" or not (main or static_allowed(request.url, request.resource_type)):
            return await route.abort()
        if main:
            self.main_fetched = True
        res = None
        try:
            # No uninspected redirect hops, including subresources.
            res = await route.fetch(max_redirects=0, timeout=14000, max_retries=0)
            if main:
                check_status(res.status, res.headers.get("location", ""))
                if "content-range" in res.headers or res.url != self.expected:
                    raise ReaderError("incomplete")
                content_type = res.headers.get("content-type", "").split(";")[0].strip().lower()
                if content_type and content_type not in ("text/html", "application/xhtml+xml"):
                    raise ReaderError("http_error")
            elif res.status != 200:
                return await route.abort()
            declared = res.headers.get("content-length", "")
            if declared.isdigit() and (len(declared) > 12 or int(declared) > MAX_BYTES):
                raise ReaderError("too_large")
            body = await res.body()
            if len(body) > MAX_BYTES:
                raise ReaderError("too_large")
            if main:
                # Inspect only this document. Retain extracted public fields, never
                # headers, cookies, a HAR, or the full script object. A gate is final.
                self.response_article = inspect_document(decode(body))
            return await route.fulfill(response=res)
        except ReaderError as error:
            if main:
                self.error = error
        except Exception:
            if main:
                self.error = ReaderError("network_error")
        finally:
            if res is not None:
                await res.dispose()
        await route.abort()


def inspect_document(html):
    """An empty JS shell may render later. Other failures are terminal."""
    try:
        return extract(html)
    except ReaderError as exc:
        if exc.code != "no_body":
            raise
    return None


def reconcile(response_article, rendered_html):
    """Two views of one navigation, with no additional article request."""
    rendered = inspect_document(rendered_html)
    if rendered is None:
        if response_article is None:
            raise ReaderError("no_body")
        response_article["checks"]["response_vs_rendered"] = "response_only"
        response_article["warnings"].append("仅在主文档响应中找到正文，未能与渲染结果核对。")
        return response_article
    if rendered["extraction"] != "dom":
        # Both parses can see the same inline data. That is only one source.
        if response_article and response_article["extraction"] == "dom":
            response_article["checks"]["response_vs_rendered"] = "response_only"
            response_article["warnings"].append("渲染后只找到内嵌数据，保留主文档中的正文。")
            return response_article
        rendered["checks"]["response_vs_rendered"] = "embedded_only"
        return rendered
    if response_article is None:
        rendered["checks"]["response_vs_rendered"] = "rendered_only"
        return rendered
    compare_text(rendered, response_article, "response_vs_rendered", "渲染结果和主文档响应")
    if rendered["checks"].get("response_vs_rendered") != "match":
        raise ReaderError("incomplete")
    return rendered


async def render(browser, url):
    context = await browser.new_context(accept_downloads=False, service_workers="block")
    async def block_socket(socket):
        await socket.close()

    try:
        await context.route_web_socket("**/*", block_socket)
        tab = await context.new_page()
        target = clean_url(url)
        guard = Guard(target)
        await context.route("**/*", guard.route)
        try:
            await tab.goto(target, wait_until="domcontentloaded", timeout=20000)
        except Exception:
            if guard.error:
                raise guard.error
            raise
        if guard.error:
            raise guard.error
        if not guard.main_fetched:
            raise ReaderError("browser_error")
        stable = True
        try:
            await tab.wait_for_function(WAIT_FOR_BODY, timeout=5000)
        except asyncio.CancelledError:
            raise
        except Exception:
            # A static article may still be identifiable without a visible body.
            stable = False
        if clean_url(tab.url) != target:
            raise ReaderError("redirect_blocked")
        result = reconcile(guard.response_article, await tab.content())
        result["final_url"] = target
        if not stable:
            result["checks"]["render_stability"] = "unconfirmed"
            result["warnings"].append("没有观察到持续稳定的正文，页面可能仍在加载。")
        return result
    finally:
        await context.close()


async def launch(engine):
    options_list = [{"channel": "chrome"}, {}]
    if os.access("/usr/bin/chromium", os.X_OK):
        options_list.append({"executable_path": "/usr/bin/chromium"})
    for options in options_list:
        try:
            return await engine.chromium.launch(headless=True, chromium_sandbox=True, timeout=8000, **options)
        except Exception:
            continue
    raise ReaderError("browser_missing")


async def fetch_browser(url):
    url = clean_url(url)
    try:
        from playwright.async_api import async_playwright
    except ImportError:
        raise ReaderError("browser_missing") from None
    try:
        async with asyncio.timeout(40), async_playwright() as engine:
            browser = await launch(engine)
            try:
                result = await render(browser, url)
                return {**result, "source": "browser", "url": url}
            finally:
                await browser.close()
    except ReaderError:
        raise
    except TimeoutError:
        raise ReaderError("network_error") from None
    except Exception:
        raise ReaderError("browser_error") from None
