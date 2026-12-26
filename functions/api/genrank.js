/**
 * 소비 거울 — GenRank.com API v2 프록시 (Cloudflare Pages Function)
 *   GET /api/genrank?op=search&q=스타벅스
 *   GET /api/genrank?op=overview&id=<entityId>
 *   GET /api/genrank?op=runs&weeks=1
 *   GET /api/genrank?op=rankings&key=cafe&limit=20
 * 키는 서버 환경변수 GENRANK_API_KEY 에만 있고, 응답·화면·저장소에는 절대 넣지 않는다.
 * 성공 응답은 엣지 캐시에 저장해 같은 질문을 다시 GenRank.com에 묻지 않는다(한도 보호 + 빠른 응답).
 */
const UPSTREAM = "https://www.genrank.com/api/v2";

function json(obj, status) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

const SAFE_KEY = /^[a-zA-Z0-9][a-zA-Z0-9_-]{1,79}$/;
const SAFE_ID = /^[a-zA-Z0-9][a-zA-Z0-9_-]{5,79}$/;

export async function onRequestGet(context) {
  const { request, env } = context;
  const url = new URL(request.url);
  const op = url.searchParams.get("op") || "";
  const key = env.GENRANK_API_KEY;
  if (!key) {
    return json({
      error: "서버에 GenRank.com API 키가 설정되지 않았습니다. 환경변수 GENRANK_API_KEY를 넣어 주세요.",
      code: "NO_KEY",
    }, 503);
  }

  let up = null, ttl = 3600;
  if (op === "search") {
    const q = (url.searchParams.get("q") || "").trim();
    if (q.length < 2 || q.length > 100) return json({ error: "q는 2~100자여야 합니다.", code: "VALIDATION_ERROR" }, 400);
    up = `${UPSTREAM}/entities/search?language=ko&limit=5&q=${encodeURIComponent(q)}`;
    ttl = 21600;
  } else if (op === "overview") {
    const id = (url.searchParams.get("id") || "").trim();
    if (!SAFE_ID.test(id)) return json({ error: "id가 올바르지 않습니다.", code: "VALIDATION_ERROR" }, 400);
    up = `${UPSTREAM}/entities/${encodeURIComponent(id)}/overview?language=ko`;
    ttl = 21600;
  } else if (op === "runs") {
    const weeks = Math.min(26, Math.max(1, parseInt(url.searchParams.get("weeks") || "1", 10) || 1));
    up = `${UPSTREAM}/runs?language=ko&weeks=${weeks}`;
    ttl = 3600;
  } else if (op === "rankings") {
    const ckey = (url.searchParams.get("key") || "").trim();
    if (!SAFE_KEY.test(ckey)) return json({ error: "key가 올바르지 않습니다.", code: "VALIDATION_ERROR" }, 400);
    const limit = Math.min(100, Math.max(1, parseInt(url.searchParams.get("limit") || "20", 10) || 20));
    up = `${UPSTREAM}/categories/${encodeURIComponent(ckey)}/rankings?language=ko&limit=${limit}`;
    ttl = 3600;
  } else {
    return json({ error: "알 수 없는 op입니다 (search | overview | runs | rankings).", code: "VALIDATION_ERROR" }, 400);
  }

  let cache = null;
  try { cache = caches.default; } catch (e) { cache = null; }
  const cacheKey = new Request(up, { method: "GET" });
  if (cache) {
    try {
      const hit = await cache.match(cacheKey);
      if (hit) {
        const h = new Headers(hit.headers);
        h.set("X-Mirror-Cache", "hit");
        return new Response(hit.body, { status: hit.status, headers: h });
      }
    } catch (e) { /* 캐시는 있으면 좋은 것 */ }
  }

  let r = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      r = await fetch(up, { headers: { Authorization: `Bearer ${key}`, Accept: "application/json" } });
    } catch (e) {
      return json({ error: "GenRank.com에 연결하지 못했습니다.", code: "UPSTREAM_UNREACHABLE" }, 503);
    }
    if (r.status === 503 && attempt === 0) { await new Promise((res) => setTimeout(res, 700)); continue; }
    break;
  }

  const text = await r.text();
  const headers = new Headers({
    "content-type": "application/json; charset=utf-8",
    "cache-control": r.ok ? `public, max-age=0, s-maxage=${ttl}` : "no-store",
    "X-Mirror-Cache": "miss",
  });
  const ra = r.headers.get("retry-after");
  if (ra) headers.set("Retry-After", ra);

  if (r.ok && cache) {
    try {
      await cache.put(cacheKey, new Response(text, {
        status: r.status,
        headers: { "content-type": "application/json; charset=utf-8", "cache-control": `public, s-maxage=${ttl}` },
      }));
    } catch (e) { /* 캐시 저장 실패는 응답에 영향 없음 */ }
  }
  if (!r.ok) {
    let body = text;
    try { JSON.parse(text); } catch (e) { body = JSON.stringify({ error: "GenRank.com API 오류 (HTTP " + r.status + ")", code: "UPSTREAM_" + r.status }); }
    return new Response(body, { status: r.status, headers });
  }
  return new Response(text, { status: r.status, headers });
}

export async function onRequest() {
  return json({ error: "GET만 지원합니다.", code: "METHOD_NOT_ALLOWED" }, 405);
}
