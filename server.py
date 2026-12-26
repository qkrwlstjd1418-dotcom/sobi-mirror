#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
소비 거울 로컬 개발 서버 (Python 표준 라이브러리만 사용).
  GENRANK_API_KEY=grk_... python3 server.py  [--port 8787]
  - 정적 파일: 현재 폴더
  - GET /api/genrank?op=...  → GenRank.com API v2 프록시 (키는 환경변수에서만 읽는다)
  - GET /c/<key>             → 카테고리 SSR 페이지
프로덕션(Cloudflare Pages)의 functions/api/genrank.js, functions/c/[key].js 와 같은 동작.
"""
import json, os, re, sys, urllib.parse, urllib.request, urllib.error
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler

ROOT = os.path.dirname(os.path.abspath(__file__))
UPSTREAM = "https://www.genrank.com/api/v2"
SAFE_KEY = re.compile(r"^[a-zA-Z0-9][a-zA-Z0-9_-]{1,79}$")
SAFE_ID = re.compile(r"^[a-zA-Z0-9][a-zA-Z0-9_-]{5,79}$")
KEY = os.environ.get("GENRANK_API_KEY", "").strip()


def upstream(path):
    req = urllib.request.Request(UPSTREAM + path, headers={"Authorization": f"Bearer {KEY}", "Accept": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            return r.status, r.read().decode("utf-8", "replace"), dict(r.headers)
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode("utf-8", "replace"), dict(e.headers)
    except Exception as e:  # noqa
        return 503, json.dumps({"error": "GenRank.com에 연결하지 못했습니다.", "code": "UPSTREAM_UNREACHABLE"}), {}


def esc(s):
    return (str(s or "").replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
            .replace('"', "&quot;").replace("'", "&#39;"))


CAT_HTML = """<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>{title}</title><meta name="description" content="{desc}"><link rel="canonical" href="/c/{key}"><meta property="og:title" content="{title}">
<meta property="og:description" content="{desc}"><meta property="og:image" content="/og.png">
<style>body{{background:#f4f2ed;color:#171614;font-family:"Apple SD Gothic Neo","Malgun Gothic","Noto Sans KR",sans-serif;line-height:1.6;margin:0}}
.wrap{{max-width:760px;margin:0 auto;padding:28px 20px 60px}}h1{{font-family:"Nanum Myeongjo",serif;font-size:36px;margin:6px 0 2px}}
.k{{font-size:13px;letter-spacing:.1em;color:#7a756b;margin:0}}hr{{border:0;border-top:2px solid #171614}}
ol{{padding-left:1.3em}}li{{padding:6px 0;border-bottom:1px dashed #e2ddd2}}li span{{float:right;font-family:monospace}}
.small{{font-size:13.5px;color:#7a756b}}footer{{margin-top:36px;border-top:2px solid #171614;padding-top:12px;font-size:14px}}</style></head>
<body><div class="wrap">{body}</div></body></html>"""


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=ROOT, **kw)

    def log_message(self, fmt, *args):  # 조용히
        sys.stderr.write("%s - %s\n" % (self.address_string(), fmt % args))

    def _send(self, status, body, ctype="application/json; charset=utf-8", extra=None):
        data = body.encode("utf-8") if isinstance(body, str) else body
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        path, qs = parsed.path, urllib.parse.parse_qs(parsed.query)
        if path == "/api/genrank":
            return self._api(qs)
        if path.startswith("/c/"):
            return self._category(path[3:])
        return super().do_GET()

    def _api(self, qs):
        op = (qs.get("op") or [""])[0]
        if not KEY:
            return self._send(503, json.dumps({"error": "서버에 GenRank.com API 키가 설정되지 않았습니다. 환경변수 GENRANK_API_KEY를 넣어 주세요.", "code": "NO_KEY"}, ensure_ascii=False))
        if op == "search":
            q = (qs.get("q") or [""])[0].strip()
            if not (2 <= len(q) <= 100):
                return self._send(400, json.dumps({"error": "q는 2~100자여야 합니다.", "code": "VALIDATION_ERROR"}, ensure_ascii=False))
            status, body, hdr = upstream("/entities/search?language=ko&limit=5&q=" + urllib.parse.quote(q))
        elif op == "overview":
            eid = (qs.get("id") or [""])[0].strip()
            if not SAFE_ID.match(eid):
                return self._send(400, json.dumps({"error": "id가 올바르지 않습니다.", "code": "VALIDATION_ERROR"}, ensure_ascii=False))
            status, body, hdr = upstream(f"/entities/{urllib.parse.quote(eid)}/overview?language=ko")
        elif op == "runs":
            weeks = max(1, min(26, int((qs.get("weeks") or ["1"])[0] or 1)))
            status, body, hdr = upstream(f"/runs?language=ko&weeks={weeks}")
        elif op == "rankings":
            ck = (qs.get("key") or [""])[0].strip()
            if not SAFE_KEY.match(ck):
                return self._send(400, json.dumps({"error": "key가 올바르지 않습니다.", "code": "VALIDATION_ERROR"}, ensure_ascii=False))
            limit = max(1, min(100, int((qs.get("limit") or ["20"])[0] or 20)))
            status, body, hdr = upstream(f"/categories/{urllib.parse.quote(ck)}/rankings?language=ko&limit={limit}")
        else:
            return self._send(400, json.dumps({"error": "알 수 없는 op입니다.", "code": "VALIDATION_ERROR"}, ensure_ascii=False))
        extra = {}
        if hdr.get("Retry-After"):
            extra["Retry-After"] = hdr["Retry-After"]
        if status >= 400:
            try:
                json.loads(body)
            except Exception:
                body = json.dumps({"error": f"GenRank.com API 오류 (HTTP {status})", "code": f"UPSTREAM_{status}"}, ensure_ascii=False)
        return self._send(status, body, extra=extra)

    def _category(self, key):
        key = urllib.parse.unquote(key)
        if not SAFE_KEY.match(key):
            return self._send(404, CAT_HTML.format(title="카테고리를 찾을 수 없어요 | 소비 거울", desc="없는 카테고리 주소입니다.", key=esc(key), body='<p class="k">소비 거울</p><h1>카테고리를 찾을 수 없어요</h1><hr><p><a href="/">홈으로</a></p>'), "text/html; charset=utf-8")
        if not KEY:
            body = (f'<p class="k">소비 거울 · 카테고리 {esc(key)}</p><h1>아직 순위를 불러오지 않았어요</h1><hr>'
                    f'<p>서버에 GenRank.com API 키(GENRANK_API_KEY)를 설정하면 이 카테고리의 한국어 지수 순위가 표시됩니다.</p>'
                    f'<p class="small">원본: <a href="https://www.genrank.com/ko-kr/c/{esc(key)}">GenRank.com의 이 카테고리 페이지</a> · 출처: GenRank.com</p><p><a href="/">소비 거울 홈으로</a></p>')
            return self._send(503, CAT_HTML.format(title="GenRank.com API 키 설정이 필요해요 | 소비 거울", desc="GENRANK_API_KEY를 설정하면 순위가 표시됩니다.", key=esc(key), body=body), "text/html; charset=utf-8")
        st1, b1, _ = upstream(f"/categories/{urllib.parse.quote(key)}?language=ko")
        st2, b2, _ = upstream(f"/categories/{urllib.parse.quote(key)}/rankings?language=ko&limit=20")
        try:
            detail = json.loads(b1) if st1 == 200 else None
            rank = json.loads(b2) if st2 == 200 else None
        except Exception:
            detail, rank = None, None
        if not detail or not detail.get("category"):
            body = (f'<p class="k">소비 거울</p><h1>이 카테고리를 찾지 못했어요</h1><hr>'
                    f'<p><a href="https://www.genrank.com/ko-kr/c/{esc(key)}">GenRank.com에서 확인하기</a> · <a href="/">소비 거울 홈으로</a></p>')
            return self._send(404, CAT_HTML.format(title="카테고리를 찾을 수 없어요 | 소비 거울", desc="GenRank.com에서 이 카테고리를 찾지 못했습니다.", key=esc(key), body=body), "text/html; charset=utf-8")
        name = detail["category"].get("name_ko") or detail["category"].get("name_en") or key
        week = (detail.get("rollup") or {}).get("latest_week") or (rank or {}).get("week_start") or ""
        leaders = detail["category"].get("leaders") or []
        rows = (rank or {}).get("rankings") or []
        items = "".join(f'<li><a href="https://www.genrank.com/ko-kr/e/{urllib.parse.quote(r["slug"])}">{esc(r["name"])}</a><span>{r["rank"]}위</span></li>' for r in rows)
        lead = " · ".join(esc(l["name"]) for l in leaders)
        body = (f'<p class="k">소비 거울 · 카테고리별 순위 · 측정 주 {esc(week)}</p><h1>{esc(name)}</h1><hr>'
                f'<p>GenRank.com 한국어 지수에서 <b>{esc(name)}</b> 카테고리에 AI가 가장 많이 부른 상위 20곳이다.</p>'
                f'<p class="small">AI 추천 1~3위: {lead}</p><ol>{items}</ol>'
                f'<p class="small">출처: <b>GenRank.com</b> · <a href="https://www.genrank.com/ko-kr/c/{esc(key)}">GenRank.com의 이 카테고리 페이지</a></p>'
                f'<p>→ <a href="/">내 카드 내역으로 ‘AI 추천 닮은 소비 점수’ 보기</a></p><footer>출처: GenRank.com</footer>')
        title = f"{name} — AI 추천 순위 {week} 측정 주 | 소비 거울"
        desc = f"GenRank.com 한국어 지수 ({week} 측정 주) ‘{name}’ 카테고리 AI 추천 상위 20곳. 1~3위: {', '.join(l['name'] for l in leaders)}."
        return self._send(200, CAT_HTML.format(title=esc(title), desc=esc(desc), key=esc(key), body=body), "text/html; charset=utf-8")


if __name__ == "__main__":
    port = 8787
    if "--port" in sys.argv:
        port = int(sys.argv[sys.argv.index("--port") + 1])
    print(f"소비 거울 dev server: http://127.0.0.1:{port}  (GENRANK_API_KEY {'set' if KEY else 'NOT SET'})")
    ThreadingHTTPServer(("127.0.0.1", port), Handler).serve_forever()
