#!/usr/bin/env python3
"""소비 거울 — Cloudflare Pages Direct Upload 용 dist/ 빌드 (0토큰, 표준 라이브러리만).

Cloudflare Pages 의 Direct Upload API 는 `functions/` 디렉터리 파일 기반 라우팅을 빌드하지 않는다.
그래서 같은 코드(`functions/api/genrank.js`, `functions/c/[key].js`)를 Pages 의 advanced mode
`_worker.js` 하나로 묶고, 나머지 정적 파일과 함께 `dist/` 에 둔다.

  python3 tools/build_pages.py            # genrank/dist/ 생성
  python3 tools/build_pages.py --check    # 생성 결과의 금지 패턴(키 등) 검사만

배포: `python3 tools/deploy_pages.py` (vault 의 CF_API_TOKEN·GENRANK_API_KEY 를 환경변수로만 받는다).
"""
import os
import re
import shutil
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.dirname(HERE)
DIST = os.path.join(SRC, "dist")

STATIC_FILES = ["index.html", "style.css", "app.js", "og.png", "robots.txt", "sitemap.xml"]
STATIC_DIRS = ["samples"]

WORKER_HEAD = """/* 소비 거울 — Cloudflare Pages advanced-mode worker.
 * `functions/api/genrank.js` 와 `functions/c/[key].js` 를 그대로 묶은 파일이다 (tools/build_pages.py 생성).
 * 비밀값 없음: GenRank.com API 키는 env.GENRANK_API_KEY 에서만 읽는다.
 *   GET /api/genrank?op=search|overview|runs|rankings   → API v2 프록시 (엣지 캐시)
 *   GET /c/{key}                                         → 카테고리별 SSR 페이지
 *   그 밖의 경로                                          → env.ASSETS 정적 파일
 */
"""

WORKER_TAIL = """
export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (path === "/api/genrank") {
      if (request.method !== "GET" && request.method !== "HEAD") return __api.onRequest();
      return __api.onRequestGet({ request, env, ctx });
    }

    const m = path.match(/^\\/c\\/([^/]+)\\/?$/);
    if (m) {
      if (request.method !== "GET" && request.method !== "HEAD") {
        return new Response("Method Not Allowed", { status: 405, headers: { allow: "GET, HEAD" } });
      }
      let key = m[1];
      try { key = decodeURIComponent(key); } catch (e) { /* 핸들러가 404 로 처리 */ }
      return __cat.onRequestGet({ request, env, ctx, params: { key } });
    }

    return env.ASSETS.fetch(request);
  },
};
"""


def strip_exports(src):
    """모듈 최상위의 `export ` 키워드만 뗀다 (IIFE 안에 넣기 위해)."""
    out, n = re.subn(r"^export\s+(?=(async\s+)?function\b|const\b|let\b)", "", src, flags=re.M)
    return out, n


def make_worker():
    api_src = open(os.path.join(SRC, "functions/api/genrank.js"), encoding="utf-8").read()
    cat_src = open(os.path.join(SRC, "functions/c/[key].js"), encoding="utf-8").read()
    api_body, n_api = strip_exports(api_src)
    cat_body, n_cat = strip_exports(cat_src)
    if n_api != 2 or n_cat != 1:
        raise SystemExit(f"export 개수가 예상과 다릅니다: api={n_api} (2 기대), cat={n_cat} (1 기대)")
    if "__api" in api_body or "__cat" in cat_body:
        raise SystemExit("이름 충돌(__api/__cat)")
    worker = (
        WORKER_HEAD
        + "const __api = (() => {\n"
        + api_body
        + "\n  return { onRequestGet, onRequest };\n})();\n\n"
        + "const __cat = (() => {\n"
        + cat_body
        + "\n  return { onRequestGet };\n})();\n"
        + WORKER_TAIL
    )
    return worker


def build():
    if os.path.isdir(DIST):
        shutil.rmtree(DIST)
    os.makedirs(DIST)
    copied = []
    for f in STATIC_FILES:
        src = os.path.join(SRC, f)
        if not os.path.isfile(src):
            raise SystemExit(f"필요한 파일이 없습니다: {f}")
        shutil.copy2(src, os.path.join(DIST, f))
        copied.append(f)
    for d in STATIC_DIRS:
        shutil.copytree(os.path.join(SRC, d), os.path.join(DIST, d))
        copied.append(d + "/")
    worker = make_worker()
    with open(os.path.join(DIST, "_worker.js"), "w", encoding="utf-8") as fp:
        fp.write(worker)
    copied.append("_worker.js")
    return copied, len(worker)


BAD_PATTERNS = [
    (re.compile(r"grk_[A-Za-z0-9_\-]{8,}"), "GenRank API 키처럼 보이는 문자열"),
    (re.compile(r"Bearer\s+[A-Za-z0-9_\-\.]{24,}"), "Bearer 토큰처럼 보이는 문자열"),
    (re.compile(r"[A-Za-z0-9._%+\-]+@(gmail|naver|kakao|hanmail|daum)\.(com|net)"), "개인 이메일"),
    (re.compile(r"(?<![0-9])(01[016789]|\+82[ .-]?10)[ .-]?[0-9]{3,4}[ .-]?[0-9]{4}(?![0-9])"), "휴대전화번호"),
]

# 공개 저장소에 넣지 않는 로컬 전용 파일 (.gitignore 와 같은 목록)
SKIP_NAMES = {"SUBMISSION.md"}


def check(path):
    hits = []
    for base, _dirs, names in os.walk(path):
        if ".git" in base.split(os.sep) or "dist" in base.split(os.sep):
            continue
        for n in names:
            if n in SKIP_NAMES:
                continue
            if not re.search(r"\.(js|html|css|md|py|txt|xml|json|csv)$", n):
                continue
            p = os.path.join(base, n)
            text = open(p, encoding="utf-8", errors="replace").read()
            for rx, label in BAD_PATTERNS:
                for m in rx.finditer(text):
                    hits.append((os.path.relpath(p, path), label, m.group(0)[:6] + "…"))
    return hits


if __name__ == "__main__":
    if "--check" in sys.argv:
        h = check(SRC)
        print("bad_pattern_hits:", len(h))
        for x in h[:20]:
            print(" ", x)
        sys.exit(1 if h else 0)
    files, size = build()
    print("dist_files:", files)
    print("worker_bytes:", size)
