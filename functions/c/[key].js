/**
 * 소비 거울 — 카테고리별 정적 주소 페이지 (Cloudflare Pages Function, SSR)
 *   GET /c/{key}  →  GenRank.com 한국어 지수 "{name}" 카테고리 상위 20곳을 첫 HTML에 그대로 담는다.
 * 검색엔진·AI 검색이 읽을 수 있도록 서버에서 렌더링하고, 페이지마다 title·meta description·og를 붙인다.
 */
const UPSTREAM = "https://www.genrank.com/api/v2";
const SAFE_KEY = /^[a-zA-Z0-9][a-zA-Z0-9_-]{1,79}$/;

function esc(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function shell({ title, desc, canonical, body, noindex, ogImage }) {
  return `<!doctype html>
<html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(desc)}">
<meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(desc)}">
<meta property="og:type" content="article"><meta property="og:url" content="${esc(canonical)}"><meta property="og:image" content="${esc(ogImage || "/og.png")}">
<link rel="canonical" href="${esc(canonical)}">
${noindex ? '<meta name="robots" content="noindex">' : ""}
<style>
:root{--paper:#f4f2ed;--ink:#171614;--soft:#4d4a44;--line:#cfc9bc;--stamp:#b5321f}
*{box-sizing:border-box}body{margin:0;background:var(--paper);color:var(--ink);font-family:"Apple SD Gothic Neo","Malgun Gothic","Noto Sans KR",system-ui,sans-serif;line-height:1.6;font-size:17px}
.wrap{max-width:760px;margin:0 auto;padding:28px 20px 60px}a{color:var(--ink);text-underline-offset:3px}a:hover{color:var(--stamp)}
h1{font-family:"Nanum Myeongjo","Noto Serif KR",serif;font-size:36px;margin:6px 0 2px}
.k{font-size:13px;letter-spacing:.1em;color:#7a756b;margin:0}
hr{border:0;border-top:2px solid var(--ink);margin:12px 0 0}
ol{padding-left:1.3em;margin:14px 0}li{padding:6px 0;border-bottom:1px dashed #e2ddd2}
li a{font-weight:700}li span{float:right;font-family:ui-monospace,"Courier New",monospace;font-size:15px}
.small{font-size:13.5px;color:#7a756b}footer{margin-top:36px;border-top:2px solid var(--ink);padding-top:12px;font-size:14px;color:var(--soft)}
</style></head><body><div class="wrap">${body}</div></body></html>`;
}

export async function onRequestGet(context) {
  const { params, env, request } = context;
  const key = String((params && params.key) || "").trim();
  const origin = new URL(request.url).origin;
  const canonical = origin + "/c/" + encodeURIComponent(key);
  const ogImage = origin + "/og.png";
  const apiKey = env.GENRANK_API_KEY;

  if (!SAFE_KEY.test(key)) {
    return new Response(shell({ title: "카테고리를 찾을 수 없어요 | 소비 거울", desc: "없는 카테고리 주소입니다.", canonical, noindex: true,
      body: `<p class="k">소비 거울</p><h1>카테고리를 찾을 수 없어요</h1><hr><p><a href="/">소비 거울 홈으로</a></p>` }), { status: 404, headers: { "content-type": "text/html; charset=utf-8" } });
  }
  if (!apiKey) {
    return new Response(shell({ title: "GenRank.com API 키 설정이 필요해요 | 소비 거울", desc: "서버에 GENRANK_API_KEY를 설정하면 이 카테고리의 순위가 표시됩니다.",
      canonical, noindex: true,
      body: `<p class="k">소비 거울 · 카테고리 ${esc(key)}</p><h1>아직 순위를 불러오지 않았어요</h1><hr>
        <p>이 페이지는 서버에 GenRank.com API 키(<code>GENRANK_API_KEY</code>)가 설정되면 GenRank.com의 한국어 지수 순위를 그대로 보여 줍니다.</p>
        <p class="small">원본: <a href="https://www.genrank.com/ko-kr/c/${encodeURIComponent(key)}" rel="noopener">GenRank.com의 이 카테고리 페이지</a> · 출처: GenRank.com</p>
        <p><a href="/">소비 거울 홈으로</a></p>` }), { status: 503, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
  }

  const H = { Authorization: `Bearer ${apiKey}`, Accept: "application/json" };
  let detail = null, rank = null;
  try {
    const [rd, rr] = await Promise.all([
      fetch(`${UPSTREAM}/categories/${encodeURIComponent(key)}?language=ko`, { headers: H }),
      fetch(`${UPSTREAM}/categories/${encodeURIComponent(key)}/rankings?language=ko&limit=20`, { headers: H }),
    ]);
    if (rd.ok) detail = await rd.json();
    if (rr.ok) rank = await rr.json();
  } catch (e) { /* 아래에서 오류 페이지 */ }

  if (!detail || !detail.category) {
    return new Response(shell({ title: "카테고리를 찾을 수 없어요 | 소비 거울", desc: "GenRank.com에서 이 카테고리를 찾지 못했습니다.", canonical, noindex: true,
      body: `<p class="k">소비 거울</p><h1>이 카테고리를 찾지 못했어요</h1><hr><p><a href="https://www.genrank.com/ko-kr/c/${encodeURIComponent(key)}" rel="noopener">GenRank.com에서 확인하기</a> · <a href="/">소비 거울 홈으로</a></p>` }), { status: 404, headers: { "content-type": "text/html; charset=utf-8" } });
  }

  const name = detail.category.name_ko || detail.category.name_en || key;
  const week = (detail.rollup && detail.rollup.latest_week) || (rank && rank.week_start) || "";
  const leaders = detail.category.leaders || [];
  const rows = (rank && rank.rankings) || [];
  const escName = esc(name);

  const items = rows.map((r) => `<li><a href="https://www.genrank.com/ko-kr/e/${encodeURIComponent(r.slug)}" rel="noopener">${esc(r.name)}</a><span>${r.rank}위</span></li>`).join("");
  const leadersLine = leaders.map((l) => `<a href="https://www.genrank.com/ko-kr/e/${encodeURIComponent(l.slug)}" rel="noopener">${esc(l.name)}</a>`).join(" · ");

  const title = `${name} — AI 추천 순위 ${week ? week + " 측정 주" : ""} | 소비 거울`;
  const desc = `GenRank.com 한국어 지수 ${week ? "(" + week + " 측정 주) " : ""}‘${name}’ 카테고리 AI 추천 상위 20곳. 1~3위: ${leaders.map((l) => l.name).join(", ")}. 내 카드 내역이 AI 추천과 얼마나 닮았는지도 볼 수 있어요.`;
  const body = `
<p class="k">소비 거울 · 카테고리별 순위 · 측정 주 ${esc(week)}</p>
<h1>${escName}</h1>
<hr>
<p>GenRank.com 한국어 지수에서 <b>${escName}</b> 카테고리에 AI가 가장 많이 부른 상위 20곳이다${rows.length ? "" : " (아직 순위 응답이 비어 있음)"}.</p>
${leaders.length ? `<p class="small">AI 추천 1~3위: ${leadersLine}</p>` : ""}
<ol>${items}</ol>
<p class="small">순위는 품질·판매 순위가 아니라 AI 답변에 이름이 오른 빈도로 매긴 GenRank.com의 점수다. 출처: <b>GenRank.com</b> · <a href="https://www.genrank.com/ko-kr/c/${encodeURIComponent(key)}" rel="noopener">GenRank.com의 이 카테고리 페이지</a></p>
<p>→ <a href="/">내 카드 내역으로 ‘AI 추천 닮은 소비 점수’ 보기</a></p>
<footer>출처: GenRank.com · 소비 거울은 GenRank.com 개발·영상 공모전 2027 개발 트랙 출품작.</footer>`;
  return new Response(shell({ title, desc, canonical, ogImage, body }), {
    status: 200,
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "public, max-age=0, s-maxage=3600" },
  });
}
