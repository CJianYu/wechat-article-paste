"""Offline public MCP integration tests. No live links and no browser profile."""
from pathlib import Path
import hashlib
import json
import sys
import unittest

import httpx
from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client

ROOT = Path(__file__).resolve().parent / "plugins" / "tiedu"
sys.path.insert(0, str(ROOT))
import reader
import tiedu
import browser_reader as browser

URL = "https://mp.weixin.qq.com/s/OfflineOnlyFixture"
ARTICLE = '<h1 id="activity-name">雾凇</h1><div id="js_content"><p>天亮了。</p><p>树梢一片白。</p></div>'

# Only the test subprocess gets a canned transport. No test switch in the product.
SERVER = """
import httpx
import tiedu
from reader import download
requests = 0
def fixture(request):
    global requests
    requests += 1
    assert requests == 1
    assert request.url.path == '/s/OfflineOnlyFixture'
    assert request.method == 'GET' and 'cookie' not in request.headers
    html = '<h1 id="activity-name">小城</h1><div id="js_content">' + '<p>落日穿过云层。</p>'*1400 + '<p>尾段校验。</p></div>'
    return httpx.Response(200,headers={'Content-Type':'text/html'},text=html)
async def get(url):
    return await download(url, httpx.MockTransport(fixture))
tiedu.download = get
tiedu.make_server(tiedu.Reader("http")).run(transport="stdio")
"""


class ArticleTests(unittest.IsolatedAsyncioTestCase):
    async def test_real_mcp_transport_fake_article(self):
        params = StdioServerParameters(command=sys.executable, cwd=str(ROOT), args=["-B", "-c", SERVER])
        async with stdio_client(params) as (source, sink), ClientSession(source, sink) as client:
            await client.initialize()
            tools = (await client.list_tools()).tools
            self.assertEqual([t.name for t in tools], ["read_wechat_article"])
            self.assertTrue(tools[0].annotations.readOnlyHint)
            self.assertEqual(tools[0].inputSchema["required"], ["url"])

            async def call(**args):
                r = await client.call_tool(tools[0].name, arguments=args)
                self.assertFalse(r.isError)
                return json.loads(r.content[0].text)

            self.assertEqual((await call(url="https://example.org"))["status"], "invalid_url")
            item = await call(url=URL)
            self.assertFalse(item["cache_hit"])
            self.assertTrue(item["next_cursor"])
            result = ""
            while True:
                self.assertEqual(item["status"], "ok")
                self.assertEqual(item["offset"], len(result))
                result += item["markdown"]
                if item["next_cursor"] is None:
                    break
                self.assertLess(len(result), 50000)
                item = await call(url=URL, cursor=item["next_cursor"])
                self.assertTrue(item["cache_hit"])
            self.assertEqual(hashlib.sha256(result.encode()).hexdigest(), item["markdown_sha256"])
            self.assertEqual(result.count("落日穿过云层。"), 1400)
            self.assertTrue(result.endswith("尾段校验。"))
            self.assertEqual((await call(url=URL,cursor="bad"))["status"],"stale_cursor")

    async def test_http_status(self):
        for code, location, expected in [
            (206,"","incomplete"), (403,"","restricted"), (404,"","unavailable"),
            (429,"","throttled"), (302,"/s/Elsewhere","redirect_blocked"),
            (301,"/captcha","verification_required"), (500,"","http_error")
        ]:
            seen = []
            def reply(req):
                seen.append(str(req.url))
                return httpx.Response(code, headers={"location": location}, text=ARTICLE)
            with self.subTest(code=code), self.assertRaises(reader.ReaderError) as cm:
                await reader.download(URL,httpx.MockTransport(reply))
            self.assertEqual(cm.exception.code,expected)
            self.assertEqual(seen,[URL])

    def test_rejects_preview_or_incomplete_text(self):
        for raw,status in [
            ('<p>当前访问异常，请完成验证</p>',"verification_required"),
            ('<p>没有访问权限</p>',"restricted"),
            (ARTICLE+'<script>is_preview=1</script>',"restricted"),
            (ARTICLE+'<p>付费阅读</p>',"restricted"),
            (ARTICLE.replace("树梢一片白。","仅展示部分内容"),"incomplete"),
            (ARTICLE+"""<script>window.cgiDataNew = {content_noencode: '<p>不同正文</p>'}</script>""","incomplete"),
            ('<meta property="og:description" content="摘要">',"no_body")
        ]:
            with self.subTest(status=status), self.assertRaises(reader.ReaderError) as cm:
                reader.extract(raw)
            self.assertEqual(cm.exception.code,status)
            self.assertNotIn("markdown",cm.exception.result())

    def test_link_validation(self):
        for url in [URL+"?key=private", URL+"?pass_ticket=dummy", URL+"#token=dummy",
                    URL.replace(".com/",".com.example/"), "file:///tmp/fiction"]:
            with self.assertRaises(reader.ReaderError):
                reader.clean_url(url)
        self.assertEqual(reader.clean_url(URL+"?scene=4#rd"),URL)
        long = "https://mp.weixin.qq.com/s?__biz=Example&mid=1&idx=2&sn=xyz0123"
        self.assertEqual(reader.clean_url(long+"&scene=2"),long)

    def test_network_response_vs_rendered(self):
        self.assertEqual(browser.reconcile(reader.extract(ARTICLE), ARTICLE)["checks"]["response_vs_rendered"],"match")
        with self.assertRaises(reader.ReaderError) as cm:
            browser.reconcile(reader.extract(ARTICLE), ARTICLE.replace("一片白","另一段"))
        self.assertEqual(cm.exception.code,"incomplete")
        self.assertFalse(browser.static_allowed(URL,"xhr"))
        self.assertFalse(browser.static_allowed("https://example.org/js","script"))

    def test_embedded_unicode_and_media(self):
        raw = """<script>window.cgiDataNew = {title: '散步',content_noencode: '<p>西风。</p><img><p>月光。</p>'}</script>"""
        item = reader.extract(raw)
        self.assertEqual(item["image_count"],1)
        self.assertEqual(item["extraction"],"cgi_data_new")
        self.assertTrue(item["markdown"].endswith("月光。"))
        self.assertEqual(reader.extract('<div id="js_content"><img></div>')["status"],"media_only")
        self.assertIn("a\nb", reader.extract('<div id="js_content"><pre>a<br>b</pre></div>')["markdown"])

    async def test_no_alternate_method_after_denial(self):
        from unittest.mock import patch
        with patch.object(browser,"fetch_browser",side_effect=reader.ReaderError("restricted")), \
             patch.object(tiedu,"fetch_http") as fallback:
            with self.assertRaises(reader.ReaderError):
                await tiedu.automatic(URL)
            fallback.assert_not_called()


if __name__ == "__main__":
    unittest.main()
