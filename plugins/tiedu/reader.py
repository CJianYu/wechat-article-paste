"""WeChat Reader. One public GET, then offline parsing without executing page scripts."""
from __future__ import annotations

import asyncio
import html
import hashlib
import re
import zlib
from datetime import datetime, timedelta, timezone
from urllib.parse import parse_qsl, urlencode, urlsplit, quote

import httpx
from lxml import etree
from lxml import html as lh

HOST = "mp.weixin.qq.com"
BASE = "https://" + HOST
MAX_BYTES = 16 * 1024 * 1024
MAX_MARKDOWN = 600_000
TZ = timezone(timedelta(hours=8))
TIPS = {
    "invalid_backend": "读取模式不受支持。",
    "invalid_url": "请使用公开公众号图文链接，不要附带登录、会话或临时预览参数。",
    "verification_required": "页面要求安全验证，未取得公开正文。",
    "incomplete": "正文被截断或多份正文不一致，无法确认全文。",
    "browser_missing": "没有可启动的受支持浏览器。请运行 python -m playwright install chromium 或配置 http 后端。",
    "browser_error": "浏览器未能正常加载这篇文章。",
    "restricted": "页面拒绝访问或提示登录、付费、预览，未提取正文。",
    "unavailable": "页面提示内容不存在、已删除或已停止访问。",
    "no_body": "没有找到可靠正文。可能是动态渲染、空页或模板变化。未把页面摘要作为正文。",
    "redirect_blocked": "页面要求跳转，已停止请求。",
    "http_error": "没有收到有效的文章网页。请检查链接及当前网络是否可访问。",
    "throttled": "请求受到频率限制。请稍后再试。",
    "encoding_error": "网页编码异常，未能可靠解码正文。",
    "network_error": "网络、证书或超时错误，未获取正文。",
    "too_large": "文件、正文或页面结构超过解析上限。",
    "stale_cursor": "续读标识无效，或文章已变更。请从第一页重新开始。",
}


class ReaderError(Exception):
    def __init__(self, code, **details):
        self.code = code
        self.details = details
        super().__init__(TIPS[code])

    def result(self):
        return {"status": self.code, "message": str(self), "next_cursor": None, **self.details}


PRIVATE_PARAMS = {
    "pass_ticket", "key", "uin", "wxtoken", "appmsg_token", "auth", "authorization",
    "token", "ticket", "preview", "is_preview", "tempkey", "tempkeysign", "session",
    "sessionid", "cookie", "signature", "access_token", "is_temp_url", "wxuin",
}


def public_fields(parts):
    fields = parse_qsl(parts.query, keep_blank_values=True, max_num_fields=100)
    fragment = parse_qsl(parts.fragment.lstrip("?"), keep_blank_values=True, max_num_fields=100)
    if any(name.strip().lower() in PRIVATE_PARAMS for name, _ in fields + fragment):
        raise ValueError("private parameters")
    return fields


def clean_url(value: str) -> str:
    """Rebuild a known article route. Never forward arbitrary hosts, tokens, or query fields."""
    bad = ReaderError("invalid_url")
    if not isinstance(value, str) or len(value) > 4096:
        raise bad
    value = value.strip().replace("&amp;", "&")
    if re.search(r"[\s\\\x00-\x1f\x7f]", value):
        raise bad
    try:
        parts = urlsplit(value)
        fields = public_fields(parts)
    except ValueError:
        raise bad from None
    if parts.scheme not in ("http", "https") or parts.netloc.lower() != HOST:
        raise bad
    if re.fullmatch(r"/s/[a-zA-Z0-9_-]{6,128}/?", parts.path):
        return BASE + parts.path.rstrip("/")
    if parts.path not in ("/s", "/s/"):
        raise bad
    rules = {"__biz": r"[A-Za-z0-9_+/=-]{2,256}", "mid": r"[0-9]{1,24}",
             "idx": r"[0-9]{1,5}", "sn": r"[A-Za-z0-9_-]{6,128}"}
    params = {}
    for key, val in fields:
        if key in rules:
            if key in params:
                raise bad
            if key == "__biz":
                val = val.replace(" ", "+")
            if not re.fullmatch(rules[key], val):
                raise bad
            params[key] = val
    if params.keys() != rules.keys():
        raise bad
    return BASE + "/s?" + urlencode([(k, params[k]) for k in rules])


def decode(raw: bytes) -> str:
    if len(raw) > MAX_BYTES:
        raise ReaderError("too_large")
    try:
        return raw.decode("utf-8-sig")
    except UnicodeDecodeError:
        if not re.search(rb"charset\s*=\s*['\"]?gb(?:k|2312|18030)", raw[:4096], re.I):
            raise ReaderError("encoding_error") from None
        try:
            return raw.decode("gb18030")
        except UnicodeDecodeError:
            raise ReaderError("encoding_error") from None


def check_status(code, location=""):
    """Only a 200 response can supply an article. A redirect is never followed."""
    if code == 200:
        return
    if 300 <= code < 400:
        status = ("verification_required" if re.search(r"captcha|verify|wappoc", location, re.I)
                  else "redirect_blocked")
    else:
        status = {206: "incomplete", 401: "restricted", 403: "restricted", 404: "unavailable",
                  410: "unavailable", 429: "throttled"}.get(code, "http_error")
    raise ReaderError(status, http_status=code)


async def read_body(response):
    encoding = response.headers.get("content-encoding", "identity").strip().lower()
    if encoding not in ("", "identity", "gzip"):
        raise ReaderError("http_error", http_status=response.status_code)
    raw = bytearray()
    if encoding == "gzip" and not response.is_stream_consumed:
        gzip = zlib.decompressobj(16 + zlib.MAX_WBITS)
        compressed = 0
        async for chunk in response.aiter_raw(65536):
            compressed += len(chunk)
            raw.extend(gzip.decompress(chunk, MAX_BYTES + 1 - len(raw)))
            if len(raw) > MAX_BYTES or compressed > MAX_BYTES:
                raise ReaderError("too_large")
        if not gzip.eof or gzip.unused_data:
            raise ReaderError("incomplete")
    else:
        async for chunk in response.aiter_bytes(65536):
            if len(raw) + len(chunk) > MAX_BYTES:
                raise ReaderError("too_large")
            raw.extend(chunk)
    return decode(bytes(raw))


async def download(url: str, transport=None) -> str:
    """Use a fresh client. No cookies, retries, redirects, script or image requests."""
    url = clean_url(url)
    headers = {"Accept": "text/html,application/xhtml+xml", "Accept-Language": "zh-CN,zh;q=0.9",
               "Accept-Encoding": "gzip, identity", "User-Agent": "WeChatReader (single article reader)"}
    try:
        async with asyncio.timeout(18), httpx.AsyncClient(
            timeout=9, headers=headers, transport=transport, follow_redirects=False
        ) as client:
            async with client.stream("GET", url) as res:
                check_status(res.status_code, res.headers.get("location", ""))
                if "content-range" in res.headers or str(res.url) != url:
                    raise ReaderError("incomplete")
                mime = res.headers.get("content-type", "").split(";")[0].strip().lower()
                if mime and mime not in ("text/html", "application/xhtml+xml"):
                    raise ReaderError("http_error", http_status=200)
                return await read_body(res)
    except (httpx.RemoteProtocolError, zlib.error):
        raise ReaderError("incomplete") from None
    except (httpx.HTTPError, httpx.InvalidURL, TimeoutError):
        raise ReaderError("network_error") from None


def flat(value):
    return re.sub(r"\s+", " ", (value or "").replace("\u200b", "").replace("\ufeff", "")).strip()


def first(doc, path):
    items = doc.xpath(path)
    if not items:
        return ""
    hit = items[0]
    return flat(hit if isinstance(hit, str) else hit.text_content())[:400]


def link_url(raw: str, image=False):
    """Do not resolve relative local paths, data URIs or a non-HTTP scheme."""
    raw = (raw or "").strip()
    if not raw or len(raw) > 2048 or re.search(r"[\x00-\x20<>\\\x7f]", raw):
        return ""
    if raw.startswith("//"):
        raw = "https:" + raw
    elif raw.startswith("/s") and not image:
        raw = BASE + raw
    try:
        path = urlsplit(raw)
        if path.scheme not in ("https", "http") or not path.hostname or "@" in path.netloc:
            return ""
        public_fields(path)
        if image and not (path.hostname.endswith((".qpic.cn", ".qlogo.cn", ".weixin.qq.com"))
                          or path.hostname in ("qpic.cn", "qlogo.cn")):
            return ""
        if path.hostname == HOST and path.path.startswith("/s"):
            return clean_url(raw)
        return quote(raw, safe=":/?&%=+_,.-~#")
    except (ValueError, ReaderError, UnicodeError):
        return ""


def literal(scripts, field, *, strict=False, js_decode=False):
    """Read one static JS string field only. Never execute/evaluate JS."""
    key = r"""(?:^|[\s,{;])['"]?(?:%s)['"]?\s*[:=]\s*(?:JsDecode\(\s*)?(['"])""" % field
    match = re.search(key, scripts)
    if not match:
        return ""
    end_quote = match[1]
    pos = match.end()
    chunks = []
    delimiter = re.compile("[\\\\" + end_quote + "]")
    while pos < len(scripts):
        found = delimiter.search(scripts, pos)
        stop = found.start() if found else -1
        if stop < 0:
            break
        chunks.append(scripts[pos:stop])
        if scripts[stop] == end_quote:
            if strict and scripts[stop + 1:].strip():
                return ""
            if js_decode and not re.match(r"\s*\)\s*(?:[,};]|$)", scripts[stop + 1:]):
                return ""
            value = "".join(chunks)
            return value.encode("utf-16", "surrogatepass").decode("utf-16", "replace")
        pos = stop + 1
        if pos >= len(scripts):
            break
        char = scripts[pos]
        pos += 1
        if char in ("x", "u"):
            count = 2 if char == "x" else 4
            digits = scripts[pos:pos+count]
            if len(digits) != count or not re.fullmatch("[0-9A-Fa-f]+", digits):
                return ""
            chunks.append(chr(int(digits, 16)))
            pos += count
        else:
            chunks.append({"n": "\n", "r": "\r", "t": "\t"}.get(char, char))
    return ""


# Only read literal values on the top-level article object. Other fields can
# include transient identifiers. Do not serialize or log the object itself.
_ASSIGN = re.compile(r"(?:^|[\n;{}])\s*window\s*\.\s*cgiDataNew\s*=\s*\{")
_FIELD = re.compile(r"""\s*(?:([a-zA-Z_]\w*)|["']([a-zA-Z_]\w*)["'])\s*:\s*""")
_PUNCT = re.compile(r"""[{}()\[\],"'/\x60]""")
_ALLOWED = {"title", "author", "nick_name", "content_noencode"}


def embedded_fields(script):
    """Scan a single static object, respecting nested values and quoting.

    Unknown JS syntax fails closed. This is not a JavaScript interpreter.
    """
    if "content_noencode" not in script:
        return {}
    start = _ASSIGN.search(script)
    if not start:
        return {}
    pos = start.end()
    fields = {}
    stack = []
    opening = {"{": "}", "[": "]", "(": ")"}
    # Split properties at commas outside of strings and nested expressions.
    field_start = pos
    count = 0
    while (token := _PUNCT.search(script, pos)) is not None:
        count += 1
        if count > 100_000:
            return {}
        c = token[0]
        pos = token.end()
        if c in "\"'":
            quote = re.compile("[\\\\" + c + "\r\n]")
            while True:
                stop = quote.search(script, pos)
                if not stop or stop[0] in "\r\n":
                    return {}
                pos = stop.end()
                if stop[0] == c:
                    break
                pos += 1
            continue
        if c in "/\x60":  # Comments, regexes, templates are outside this format.
            return {}
        if c in opening:
            if len(stack) >= 128:
                return {}
            stack.append(opening[c])
        elif stack:
            if c != "," and stack.pop() != c:
                return {}
        elif c in ",}":
            key = _FIELD.match(script, field_start, token.start())
            if key and (name := key[1] or key[2]) in _ALLOWED:
                if name in fields:
                    return {}
                fields[name] = literal(script[field_start:token.start()], name, strict=True)
            if c == "}":
                return fields
            field_start = pos
        else:
            return {}
    return {}


def embedded_article(scripts):
    for script in scripts:
        fields = embedded_fields(script)
        if fields.get("content_noencode"):
            return fields
    return {}


def published(doc, scripts):
    # Prefer the published UNIX time over a UI label localized by the browser.
    ts = re.search(r"""\bcreate_time\b['"]?\s*[:=]\s*['"]?(\d{10})\b""", scripts)
    if ts:
        return datetime.fromtimestamp(int(ts[1]), TZ).isoformat()
    value = first(doc, '//*[@id="publish_time"]') or first(doc, '//meta[@property="article:published_time"]/@content')
    if not value:
        value = literal(scripts, "create_time|publish_time|ct")[:60]
        if not value:
            m = re.search(r"""\b(?:create_time|ct)\b['"]?\s*[:=]\s*(\d{10})\b""", scripts)
            value = m[1] if m else ""
    if re.fullmatch("[0-9]{10}", value):
        return datetime.fromtimestamp(int(value), TZ).isoformat()
    return value


def parse_doc(raw):
    if not raw.strip():
        raise ReaderError("no_body")
    parser = lh.HTMLParser(no_network=True, remove_comments=True, recover=True, huge_tree=False)
    try:
        doc = lh.document_fromstring(raw, parser=parser)
    except (etree.ParserError, etree.XMLSyntaxError, ValueError, UnicodeError):
        raise ReaderError("no_body") from None
    if any("depth" in err.message.lower() or "resource limit" in err.message.lower() for err in parser.error_log):
        raise ReaderError("too_large")
    if sum(1 for _ in doc.iter()) > 85000:
        raise ReaderError("too_large")
    return doc


def class_has(name):
    return f'contains(concat(" ",normalize-space(@class)," ")," {name} ")'


def trim_tree(doc):
    for node in list(doc.iterdescendants()):
        if not isinstance(node.tag, str):
            continue
        if node.tag in ("script", "noscript", "template", "style", "object", "input", "svg"):
            node.drop_tree()
            continue
        if set(node.classes).intersection({"paywall", "pay_read_mask", "paywall-content"}):
            raise ReaderError("restricted")
        is_body = node.get("id") == "js_content" or "rich_media_content" in node.classes
        if "code-snippet__line-index" in node.classes or (not is_body and
            ("hidden" in node.attrib or node.get("aria-hidden") == "true" or
             re.search(r"(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0(?:\.0+)?\s*(?:;|$))", node.get("style", ""), re.I))):
            node.drop_tree()


def detect_gate(text):
    compact = re.sub(r"\s+", "", text)
    if re.search("环境异常|完成验证后|请进行安全验证|访问异常|请进行验证|请拖动滑块", compact):
        raise ReaderError("verification_required")
    if re.search("访问频繁|访问过于频繁|请求过于频繁", compact):
        raise ReaderError("throttled")
    if re.search("页面不存在|内容已被.{0,15}删除|该内容已被.{0,10}屏蔽|此内容因违规|该文章已被删除|内容不存在|此内容已被删除|已停止访问该网页|该链接已过期", compact):
        raise ReaderError("unavailable")
    if re.search("付费后可|付费阅读|购买后可|以下内容为付费|剩余.{0,12}付费|试读结束|登录后.{0,8}阅读|请在微信客户端打开|请在微信中打开|仅限预览|预览链接|无权访问|没有访问权限", compact):
        raise ReaderError("restricted")
    if re.search("正文已截断|内容未加载完成|仅展示部分内容|继续阅读剩余内容", compact):
        raise ReaderError("incomplete")


def clean_text(s):
    return re.sub(r"[\s\u00a0]+", " ", (s or "").replace("\u200b", "").replace("\ufeff", "")).replace("<","&lt;").replace(">", "&gt;").replace("![", "!\\[")


class Markdown:
    def __init__(self):
        self.images = 0
        self.other_media = 0
        self.text_count = 0
        self.digest = hashlib.sha256()

    def text(self, value):
        result = clean_text(value)
        self.text_count += len(result.strip())
        source = (value or "").replace("\u200b", "").replace("\ufeff", "")
        self.digest.update("".join(source.split()).encode())
        return result

    def render(self, el):
        tag = el.tag
        if tag in ("img", "mp-img"):
            self.images += 1
            alt = flat(el.get("alt"))[:80].replace("[","").replace("]","")
            url = link_url(el.get("data-src"), True) or link_url(el.get("src"), True)
            label = f"图 {self.images}" + (f" · {clean_text(alt)}" if alt and alt.lower() not in ("图片", "image") else "")
            # A regular link, not an embedded image. No third-party image is fetched.
            return f"\n\n[{label}]({url})\n\n" if url else f"\n\n【{label}，无可用公开地址】\n\n"
        if tag in ("video", "audio", "mpvoice", "iframe", "mpvideo", "mp-common-videosnap", "mp-common-mpaudio"):
            self.other_media += 1
            return "\n\n【音视频或嵌入内容，未转写】\n\n"
        if tag == "br":
            return "\n"
        if tag == "hr":
            return "\n\n---\n\n"
        if tag == "pre":
            for br in el.xpath(".//br"):
                br.tail = "\n" + (br.tail or "")
                br.drop_tag()
            lines = el.xpath("./code")
            value = ("\n".join(n.text_content() for n in lines) if len(lines) > 1 else el.text_content()).replace("\xa0", " ")
            self.text_count += len(value.strip())
            self.digest.update("".join(value.split()).encode())
            lang = re.sub("[^A-Za-z0-9+#_-]", "", el.get("data-lang", ""))[:24]
            fence = "`" * max([3] + [len(i) + 1 for i in re.findall(r"`+", value)])
            return "\n\n" + fence + lang + "\n" + value.strip("\n") + "\n" + fence + "\n\n"
        pieces = [self.text(el.text)]
        for child in el:
            pieces.extend((self.render(child), self.text(child.tail)))
        raw = "".join(pieces)
        value = raw.strip()
        if not value:
            return raw
        if re.fullmatch("h[1-6]", tag):
            return "\n\n" + "#" * int(tag[1]) + " " + value + "\n\n"
        if tag in ("p", "div", "section", "article", "ul", "ol", "figure", "table", "figcaption"):
            return "\n\n" + value + "\n\n"
        if tag == "blockquote":
            return "\n\n> " + value.replace("\n", "\n> ") + "\n\n"
        if tag == "li":
            prefix = "1. " if el.getparent().tag == "ol" else "- "
            return "\n" + prefix + value + "\n"
        if tag in ("td", "th"):
            return value + " | "
        if tag == "tr":
            return "\n| " + value + "\n"
        if tag == "a":
            url = link_url(el.get("href"))
            if url and "\n" not in value:
                return "[" + value.replace("]", "\\]") + "](" + url + ")"
        if tag in ("strong", "b") and "\n" not in value:
            return "**" + value + "**"
        if tag == "code" and "`" not in value:
            return "`" + value + "`"
        return raw


def extract(raw: str) -> dict:
    """Return only article fields. Never treat a page description as the body."""
    if len(raw) > MAX_BYTES or len(raw.encode("utf-8", "replace")) > MAX_BYTES:
        raise ReaderError("too_large")
    doc = parse_doc(raw)
    scripts_list = doc.xpath("//script/text()")
    scripts = "\n".join(scripts_list)
    trim_tree(doc)
    title = (first(doc, '//*[@id="activity-name"]') or first(doc, '//meta[@property="og:title"]/@content'))
    author = first(doc, '//meta[@name="author"]/@content') or first(doc, '//*[@id="js_author_name"]')
    account = first(doc, '//*[@id="js_name"]') or first(doc, '//*[@id="js_profile_qrcode"]//*[' + class_has("profile_nickname") + ']')
    pub = published(doc, scripts)
    bodies = doc.xpath('//*[@id="js_content"]') or doc.xpath('//*[' + class_has("rich_media_content") + ']')
    if len(bodies) > 1:
        raise ReaderError("incomplete")
    body = bodies[0] if bodies else None
    # Keep controls outside of the article separate from the article's own prose.
    if body is not None:
        for control in body.xpath('.//button|.//*[@id="js_pay_content" or @id="js_pay_area"]'):
            detect_gate(control.text_content())
        parent = body.getparent()
        if parent is not None:
            body.drop_tree()
    # Article titles and bylines may themselves discuss access restrictions.
    for node in doc.xpath('//*[@id="activity-name" or @id="js_name" or @id="js_author_name"]'):
        if node.getparent() is not None:
            node.drop_tree()
    detect_gate(doc.body.text_content() if doc.body is not None else doc.text_content())
    if re.search(r"""\b(?:is_pay_subscribe|is_pay_article|is_paid_article|paywall|is_limit_user|is_preview|is_temp_url)['"]?\s*[:=]\s*['"]?(?:1\b|true\b)""", scripts):
        raise ReaderError("restricted")
    embedded = embedded_article(scripts_list)
    title = title or flat(html.unescape(embedded.get("title", "")))[:400] or first(doc, "//title")
    author = author or flat(html.unescape(embedded.get("author", "")))[:160]
    account = (account or flat(html.unescape(embedded.get("nick_name", "")))[:160]
               or flat(html.unescape(literal(scripts, "nickname")))[:160])
    article = None
    if body is not None:
        try:
            article = render_article(body, "dom", title, author, account, pub)
        except ReaderError as error:
            if error.code != "no_body":
                raise
    if embedded and title:
        try:
            other = render_article(fragment(embedded["content_noencode"]), "cgi_data_new",
                                   title, author, account, pub)
        except ReaderError as error:
            if not article or error.code != "no_body":
                raise
        else:
            if not article:
                return other
            compare_text(article, other, "dom_vs_embedded", "网页正文和内嵌正文")
    if article is None:
        # Only accept a literal pair of title/content. No arbitrary script execution.
        marker = re.compile(r"""(?:[,{\s]|^)['"]?content['"]?\s*:\s*JsDecode\(""")
        scripts_with_data = next((s for s in scripts_list if marker.search(s)), "")
        if not scripts_with_data:
            raise ReaderError("no_body")
        data = literal(scripts_with_data[marker.search(scripts_with_data).start():], "content", js_decode=True)
        title = title or flat(html.unescape(literal(scripts_with_data, "title")))[:400]
        if not (data and title):
            raise ReaderError("no_body")
        return render_article(fragment(data), "static_js_literal", title, author, account, pub)
    return article


def fragment(data):
    if "&lt;" in data and "<" not in data:
        data = html.unescape(data)
    temp_doc = parse_doc(data)
    trim_tree(temp_doc)
    if temp_doc.body is None:
        raise ReaderError("no_body")
    return temp_doc.body


def compare_text(article, other, key, label):
    if article["status"] != "ok" or other["status"] != "ok":
        article["checks"][key] = "insufficient_text"
        article["warnings"].append(label + "至少一方没有可核对的文字。")
        return
    same = article["text_sha256"] == other["text_sha256"]
    article["checks"][key] = "match" if same else "different"
    if not same:
        raise ReaderError("incomplete", checks={key: "different"})


def render_article(body, mode, title, author, account, pub):
    for button in body.xpath(".//button|.//form"):
        detect_gate(button.text_content())
        button.drop_tree()
    # Catch gate messages that replace or terminate a normal article.
    body_text = flat(body.text_content())
    opening = re.sub(r"\s+", "", body_text[:200])
    if re.match(r"^(?:当前)?(?:环境异常|访问异常|访问过于频繁|访问频繁|请求过于频繁|请完成验证后继续访问|请进行安全验证|"
                r"请进行验证|请拖动滑块|内容已被|此内容已被|该文章已被删除|请在微信|登录后|请登录后|没有访问权限|无权访问|"
                r"仅限预览|预览链接|页面不存在|该链接已过期|内容不存在)", opening):
        detect_gate(opening)
    ending = re.sub(r"\s+", "", body_text[-220:])
    if re.search("付费后可阅读全文|购买后可继续阅读|试读结束|剩余.{0,12}付费后可读|请登录后阅读|(?:^|[。！])付费阅读$", ending):
        raise ReaderError("restricted")
    if re.search("正文已截断|内容未加载完成|仅展示部分内容|继续阅读剩余内容", ending):
        raise ReaderError("incomplete")
    if len(body_text) < 150 and not title:
        detect_gate(body_text)
    renderer = Markdown()
    try:
        md = renderer.render(body)
    except RecursionError:
        raise ReaderError("too_large") from None
    md = re.sub(r"\n(?:[ \t]*\n){2,}", "\n\n", md).strip()
    if len(md) > MAX_MARKDOWN:
        raise ReaderError("too_large")
    if not md or not (renderer.text_count or renderer.images or renderer.other_media):
        raise ReaderError("no_body")
    warnings = []
    if not title:
        warnings.append("未找到文章标题。")
    if renderer.images:
        warnings.append("保留图片位置和可用的微信图片链接，未识别图中文字。")
    if renderer.other_media:
        warnings.append("音视频或其他嵌入内容未转写。")
    if renderer.text_count < 80:
        warnings.append("正文文字较少，请核对是否依赖图片或动态加载。")
    if mode == "cgi_data_new":
        warnings.append("从网页内嵌的正文字符串提取，未与显示的正文核对。")
    if mode == "static_js_literal":
        warnings.append("从静态字符串读取，请对照原文核实完整性。")
    return dict(status="ok" if renderer.text_count else "media_only", title=title, account=account,
                author=author, published_at=pub, markdown=md, extraction=mode, checks={},
                image_count=renderer.images, text_chars=renderer.text_count,
                text_sha256=renderer.digest.hexdigest(), warnings=warnings)
