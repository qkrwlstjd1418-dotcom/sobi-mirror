#!/usr/bin/env python3
"""소비 거울 — Cloudflare Pages(sobi-mirror) Direct Upload 배포기 (0토큰, 표준 라이브러리만).

토큰·키는 환경변수로만 받고 어디에도 출력하지 않는다.
   CF_ACCOUNT_ID     (Cloudflare 계정 ID — 비밀은 아니지만 저장소에 넣지 않고 환경변수로 받는다)
  CF_API_TOKEN      (Cloudflare API 토큰 — Cloudflare Pages:Edit)
  GENRANK_API_KEY   (GenRank.com API v2 키)

사용:
  python3 tools/build_pages.py                    # 1) dist/ + _worker.js 빌드
  python3 tools/deploy_pages.py --set-key         # 2) GENRANK_API_KEY 부분 PATCH(secret_text)
  python3 tools/deploy_pages.py --deploy          # 3) dist/ 배포 (production, branch main)
  python3 tools/deploy_pages.py --status          # 최근 배포 목록
"""
import base64
import hashlib
import json
import mimetypes
import os
import sys
import urllib.error
import urllib.request
import uuid

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.dirname(HERE)
DIST = os.path.join(SRC, "dist")
ACC = (os.environ.get("CF_ACCOUNT_ID") or "").strip()
PROJECT = "sobi-mirror"
API = "https://api.cloudflare.com/client/v4"
UA = "SobiMirrorDeploy/1.0"


def acc():
    if not ACC:
        sys.exit("CF_ACCOUNT_ID 환경변수가 없습니다.")
    return ACC


def token():
    for name in ("CF_API_TOKEN", "CLOUDFLARE_API_TOKEN"):
        v = (os.environ.get(name) or "").strip()
        if v:
            return v
    sys.exit("CF_API_TOKEN 환경변수가 없습니다.")


def call(path, method="GET", body=None, tok=None, ctype="application/json", raw=False, timeout=120):
    h = {"Authorization": "Bearer " + (tok or token()), "User-Agent": UA}
    data = None
    if body is not None:
        data = body if raw else json.dumps(body).encode()
        h["Content-Type"] = ctype
    req = urllib.request.Request(API + path, method=method, data=data, headers=h)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return resp.status, json.loads(resp.read() or b"{}")
    except urllib.error.HTTPError as e:
        try:
            return e.code, json.loads(e.read() or b"{}")
        except Exception:
            return e.code, {}


def ensure_project():
    s, j = call(f"/accounts/{acc()}/pages/projects/{PROJECT}")
    if s == 200 and j.get("success"):
        return {"ok": True, "created": False, "subdomain": (j.get("result") or {}).get("subdomain")}
    s, j = call(f"/accounts/{acc()}/pages/projects", "POST", {"name": PROJECT, "production_branch": "main"})
    r = j.get("result") or {}
    return {"ok": bool(j.get("success")), "created": True, "status": s, "subdomain": r.get("subdomain"),
            "errors": j.get("errors")}


def env_keys():
    s, j = call(f"/accounts/{acc()}/pages/projects/{PROJECT}")
    dc = (j.get("result") or {}).get("deployment_configs") or {}
    out = {}
    for env_name in ("production", "preview"):
        ev = ((dc.get(env_name) or {}).get("env_vars") or {})
        out[env_name] = {k: (v.get("type") if isinstance(v, dict) else "plain") for k, v in ev.items()}
    return out


def set_key():
    """GENRANK_API_KEY 만 부분 PATCH — 기존 다른 env_vars 를 건드리지 않는다. 값은 출력하지 않는다."""
    key = (os.environ.get("GENRANK_API_KEY") or "").strip()
    if len(key) < 20:
        return {"ok": False, "error": "GENRANK_API_KEY 환경변수가 없거나 너무 짧습니다."}
    body = {"deployment_configs": {}}
    for env_name in ("production", "preview"):
        body["deployment_configs"][env_name] = {
            "env_vars": {"GENRANK_API_KEY": {"type": "secret_text", "value": key}}
        }
    s, j = call(f"/accounts/{acc()}/pages/projects/{PROJECT}", "PATCH", body)
    if not j.get("success"):
        return {"ok": False, "status": s, "errors": j.get("errors")}
    ks = env_keys()
    ok = all("GENRANK_API_KEY" in ks[e] for e in ("production", "preview"))
    return {"ok": ok, "status": s, "env_key_names": ks}


def collect(d):
    out = {}
    for base, _dirs, names in os.walk(d):
        for n in names:
            p = os.path.join(base, n)
            out[os.path.relpath(p, d).replace(os.sep, "/")] = p
    return out


def multipart(fields, files=None):
    b = "----sobi" + uuid.uuid4().hex
    parts = [f"--{b}\r\nContent-Disposition: form-data; name=\"{k}\"\r\n\r\n{v}\r\n".encode()
             for k, v in fields.items()]
    for name, (filename, ctype, data) in (files or {}).items():
        parts.append((f"--{b}\r\nContent-Disposition: form-data; name=\"{name}\"; filename=\"{filename}\"\r\n"
                      f"Content-Type: {ctype}\r\n\r\n").encode() + data + b"\r\n")
    parts.append(f"--{b}--\r\n".encode())
    return b"".join(parts), f"multipart/form-data; boundary={b}"


def deploy(branch="main"):
    if not os.path.isfile(os.path.join(DIST, "_worker.js")):
        return {"ok": False, "error": "dist/_worker.js 없음 — 먼저 python3 tools/build_pages.py 실행"}
    files = collect(DIST)
    worker_path = files.pop("_worker.js")
    items = []
    for rel, p in sorted(files.items()):
        data = open(p, "rb").read()
        items.append({"rel": rel, "hash": hashlib.md5(data).hexdigest(),
                      "ctype": mimetypes.guess_type(rel)[0] or "application/octet-stream", "data": data})

    s, j = call(f"/accounts/{acc()}/pages/projects/{PROJECT}/upload-token")
    jwt = (j.get("result") or {}).get("jwt")
    if not jwt:
        return {"ok": False, "step": "upload-token", "status": s, "errors": j.get("errors")}

    s, j = call("/pages/assets/check-missing", "POST", {"hashes": [i["hash"] for i in items]}, tok=jwt)
    missing = set(j.get("result") or [])
    todo = [i for i in items if i["hash"] in missing]
    if todo:
        payload = [{"key": i["hash"], "value": base64.b64encode(i["data"]).decode(),
                    "metadata": {"contentType": i["ctype"]}, "base64": True} for i in todo]
        s, j = call("/pages/assets/upload", "POST", payload, tok=jwt)
        if s not in (200, 201):
            return {"ok": False, "step": "assets/upload", "status": s, "errors": j.get("errors")}
        call("/pages/assets/upsert-hashes", "POST", {"hashes": [i["hash"] for i in items]}, tok=jwt)

    manifest = {"/" + i["rel"]: i["hash"] for i in items}
    wdata = open(worker_path, "rb").read()
    body, ctype = multipart({"manifest": json.dumps(manifest), "branch": branch},
                            files={"_worker.js": ("_worker.js", "application/javascript", wdata)})
    s, j = call(f"/accounts/{acc()}/pages/projects/{PROJECT}/deployments", "POST", body, ctype=ctype, raw=True)
    if s not in (200, 201) or not j.get("result"):
        return {"ok": False, "step": "deployments", "status": s, "errors": j.get("errors")}
    r = j["result"]
    return {"ok": True, "id": r.get("id"), "short_id": r.get("short_id"), "url": r.get("url"),
            "env": r.get("environment"), "aliases": r.get("aliases"),
            "files": len(items), "uploaded": len(todo), "worker_bytes": len(wdata)}


def status():
    s, j = call(f"/accounts/{acc()}/pages/projects/{PROJECT}/deployments")
    rows = [{"short_id": d.get("short_id"), "env": d.get("environment"), "url": d.get("url"),
             "created": d.get("created_on")} for d in (j.get("result") or [])[:5]]
    return {"status": s, "deployments": rows}


if __name__ == "__main__":
    if "--set-key" in sys.argv:
        print(json.dumps(set_key(), ensure_ascii=False))
    elif "--deploy" in sys.argv:
        print(json.dumps(ensure_project(), ensure_ascii=False))
        print(json.dumps(deploy(), ensure_ascii=False))
    elif "--ensure" in sys.argv:
        print(json.dumps(ensure_project(), ensure_ascii=False))
    elif "--env" in sys.argv:
        print(json.dumps(env_keys(), ensure_ascii=False))
    else:
        print(json.dumps(status(), ensure_ascii=False))
