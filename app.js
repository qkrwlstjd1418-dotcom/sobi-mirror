/* 소비 거울 — 브라우저 안에서 CSV를 읽고, GenRank.com API로 가게 이름을 확인한다.
   API는 우리 서버(/api/genrank)를 거친다. 키는 서버 환경변수에만 있다. */
(function () {
  "use strict";

  const TOP_N = 12;          // 이름을 물어볼 가게 수 (API 한도: 분당 30건)
  const TIMEOUT_MS = 9000;   // 느린 응답 안내 기준
  const CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6시간 — 같은 날 다시 열면 응답을 다시 쓰지 않는다

  const $ = (id) => document.getElementById(id);
  const state = { busy: false };

  // ---------- CSV 읽기 ----------
  function splitCsvLine(line) {
    const out = []; let cur = "", q = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (q) {
        if (c === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else q = false; }
        else cur += c;
      } else if (c === '"') q = true;
      else if (c === ",") { out.push(cur); cur = ""; }
      else cur += c;
    }
    out.push(cur);
    return out.map((s) => s.trim());
  }

  function parseAmount(s) {
    if (s == null) return NaN;
    const n = Number(String(s).replace(/[^0-9.\-]/g, ""));
    return Number.isFinite(n) ? n : NaN;
  }

  const COLS = {
    date: ["거래일시", "거래일자", "이용일자", "이용일시", "사용일", "거래일", "날짜", "일자"],
    merchant: ["가맹점명", "이용가맹점", "가맹점", "상호명", "상호", "사용처", "가게명"],
    amount: ["이용금액", "결제금액", "승인금액", "사용금액", "금액", "합계"],
  };

  function findCol(header, names) {
    for (const n of names) {
      const i = header.findIndex((h) => h.replace(/\s/g, "") === n);
      if (i >= 0) return i;
    }
    for (const n of names) {
      const i = header.findIndex((h) => h.replace(/\s/g, "").includes(n));
      if (i >= 0) return i;
    }
    return -1;
  }

  function parseCsv(text) {
    text = text.replace(/^\uFEFF/, "");
    const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
    if (!lines.length) return { rows: [], headerFound: false };
    const header = splitCsvLine(lines[0]);
    let ci = { date: findCol(header, COLS.date), merchant: findCol(header, COLS.merchant), amount: findCol(header, COLS.amount) };
    let start = 1, headerFound = true;
    if (ci.merchant < 0 || ci.amount < 0) {
      // 머리글이 없는 파일: 날짜·가게·금액 순서로 가정
      headerFound = false;
      ci = { date: 0, merchant: 1, amount: 2 };
      start = 0;
      if (!Number.isFinite(parseAmount(splitCsvLine(lines[0])[2]))) start = 1;
    }
    const rows = [];
    for (let i = start; i < lines.length; i++) {
      const c = splitCsvLine(lines[i]);
      const merchant = (c[ci.merchant] || "").trim();
      const amount = parseAmount(c[ci.amount]);
      const date = ci.date >= 0 ? (c[ci.date] || "").trim() : "";
      if (!merchant || !Number.isFinite(amount) || amount <= 0) continue; // 취소·환불 줄은 세지 않는다
      rows.push({ date, merchant, amount });
    }
    return { rows, headerFound };
  }

  function normalizeMerchant(name) {
    let s = String(name)
      .replace(/\(주\)|\(유\)|㈜|주식회사|유한회사|유한책임회사/g, "")
      .replace(/\[[^\]]*\]|\([^)]*\)/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    // 지점 꼬리표 제거: "스타벅스 강남역점" → "스타벅스 강남역"
    const parts = s.split(" ");
    if (parts.length > 1 && /(점|지점)$/.test(parts[parts.length - 1]) && parts[parts.length - 1].length >= 2) {
      parts.pop();
    }
    s = parts.join(" ").trim();
    return s || String(name).trim();
  }

  function aggregate(rows) {
    const map = new Map();
    for (const r of rows) {
      const key = normalizeMerchant(r.merchant).replace(/\s+/g, "").toLowerCase();
      if (!key) continue;
      const cur = map.get(key) || { display: normalizeMerchant(r.merchant), total: 0, count: 0 };
      cur.total += r.amount; cur.count += 1;
      if (normalizeMerchant(r.merchant).length < cur.display.length) cur.display = normalizeMerchant(r.merchant);
      map.set(key, cur);
    }
    return [...map.values()].sort((a, b) => b.total - a.total);
  }

  // ---------- API ----------
  function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

  function cacheGet(key) {
    try {
      const raw = localStorage.getItem("mirror.v1." + key);
      if (!raw) return null;
      const obj = JSON.parse(raw);
      if (Date.now() - obj.ts > CACHE_TTL_MS) return null;
      return obj.data;
    } catch (e) { return null; }
  }
  function cacheSet(key, data) {
    try { localStorage.setItem("mirror.v1." + key, JSON.stringify({ ts: Date.now(), data })); } catch (e) {}
  }

  async function callGenrank(params) {
    const qs = new URLSearchParams(params);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    try {
      const res = await fetch("/api/genrank?" + qs.toString(), { signal: ctrl.signal, headers: { Accept: "application/json" } });
      let body = null;
      try { body = await res.json(); } catch (e) {}
      return { ok: res.ok, status: res.status, body: body || {} };
    } catch (e) {
      if (e && e.name === "AbortError") return { ok: false, status: 0, timeout: true, body: {} };
      return { ok: false, status: 0, network: true, body: {} };
    } finally { clearTimeout(timer); }
  }

  // ---------- 화면 ----------
  function setProgress(text, ratio) {
    $("progress").classList.remove("hidden");
    $("progText").textContent = text;
    $("progBar").style.width = Math.round(Math.max(0, Math.min(1, ratio)) * 100) + "%";
  }
  function hideProgress() { $("progress").classList.add("hidden"); }
  function showErr(title, detail) {
    const el = $("err");
    el.innerHTML = "";
    const b = document.createElement("b"); b.textContent = title; el.appendChild(b);
    const p = document.createElement("span"); p.textContent = detail; el.appendChild(p);
    el.classList.remove("hidden"); $("result").classList.add("hidden");
  }
  function clearErr() { $("err").classList.add("hidden"); $("err").innerHTML = ""; }

  function won(n) { return Math.round(n).toLocaleString("ko-KR") + "원"; }
  // 받침 유무에 맞는 조사 고르기: josa("이마트", "은", "는") → "는"
  function josa(word, withBatchim, withoutBatchim) {
    const s = String(word == null ? "" : word).trim();
    const code = s ? s.charCodeAt(s.length - 1) : 0;
    if (code >= 0xac00 && code <= 0xd7a3) return (code - 0xac00) % 28 !== 0 ? withBatchim : withoutBatchim;
    return withoutBatchim;
  }
  function esc(s) { return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }
  function pct(n) { return Math.round(n * 10) / 10; }

  function errMessage(r) {
    const code = (r.body && r.body.code) || "";
    if (r.timeout) return "GenRank.com API가 늦게 답하고 있어요. 잠시 뒤 다시 시도해 주세요 — 이번 요청은 여기서 멈췄어요.";
    if (r.network) return "인터넷에 연결되지 않았거나 이 사이트의 API 창구에 닿지 못했어요. 연결을 확인한 뒤 다시 시도해 주세요.";
    if (r.status === 401) return "GenRank.com API 키가 없거나 만료됐어요. 서버 환경변수 GENRANK_API_KEY를 확인해 주세요.";
    if (r.status === 429) {
      const ra = r.body && r.body.retry_after_seconds;
      return (code === "QUOTA_EXCEEDED" ? "오늘 또는 이번 달 API 한도를 다 썼어요." : "잠깐 많이 물어봤어요.") + (ra ? ` ${ra}초 뒤에 다시 시도해 주세요.` : " 잠시 뒤 다시 시도해 주세요.");
    }
    if (r.status === 503) return "GenRank.com이 지금 답을 준비 중이에요. 잠시 뒤 다시 시도해 주세요.";
    if (r.status === 403) return "이 API 키로는 이 요청을 할 수 없어요.";
    return "GenRank.com API가 오류를 돌려줬어요 (HTTP " + r.status + "). " + ((r.body && r.body.error) || "");
  }

  function catLink(key) { return "https://www.genrank.com/ko-kr/c/" + encodeURIComponent(key); }
  function entLink(slug) { return "https://www.genrank.com/ko-kr/e/" + encodeURIComponent(slug); }

  function entityRow(item, isLeader) {
    const div = document.createElement("div");
    div.className = "row" + (isLeader ? " lead3" : "");
    const best = item.bestCategory;
    div.innerHTML =
      '<span class="name">' + esc(item.display) + "</span>" +
      '<span class="dots"></span>' +
      '<span class="amt">' + won(item.amount) + "</span>" +
      '<p class="meta">' +
      (best
        ? 'GenRank <a href="' + catLink(best.key) + '" target="_blank" rel="noopener">' + esc(best.name) + "</a> " + best.rank + "위 / " + best.total + "곳 · " +
          '<a href="' + entLink(item.entity.slug) + '" target="_blank" rel="noopener">' + esc(item.entity.name) + " 페이지</a>"
        : '<a href="' + entLink(item.entity.slug) + '" target="_blank" rel="noopener">' + esc(item.entity.name) + "</a> · 카테고리 순위 없음") +
      "</p>";
    return div;
  }

  // '다음에 할 일' — 결과 영수증 하단의 행동 안내 한 줄을 실제 결과에 맞게 다시 쓴다.
  function setNextAction(outside, leaders) {
    const el = $("nextCompare");
    if (!el) return;
    const o = outside && outside[0];
    const top3 = (leaders || []).slice(0, 3).map((l) => l.entity.name);
    if (!o) {
      el.textContent = leaders && leaders.length
        ? "이번 달 찾은 가게가 모두 AI 추천 1~3위 안에 들었어요. 내 CSV를 바꿔 넣어 다른 달 소비도 비교해 보세요."
        : "내 카드 내역 CSV를 넣으면 AI 추천 1~3위 브랜드와 내 지출을 바로 비교해 드려요.";
      return;
    }
    const cat = o.bestCategory;
    const catPart = cat
      ? '의 <a href="' + catLink(cat.key) + '" target="_blank" rel="noopener">' + esc(cat.name) + " 순위</a>"
      : "";
    const altPart = top3.length
      ? "AI 추천 대안 1~3위 <b>" + esc(top3.join(" · ")) + "</b>와 비교하고,"
      : 'GenRank.com <a href="' + entLink(o.entity.slug) + '" target="_blank" rel="noopener">가게 페이지</a>에서 AI 추천 대안과 비교하고,';
    el.innerHTML = "추천 밖 1위 <b>" + esc(o.display) + "</b>(" + won(o.amount) + ")" + catPart + "를 열어 " + altPart + " 다음 결제 때 어디로 쓸지 정해 보세요.";
  }

  function render(result) {
    clearErr();
    const { merchants, matched, leaders, outside, unmatched, week, score, totalMatched, totalLeaders, totalSpend, cachedHits } = result;
    $("result").classList.remove("hidden");
    const pn = $("previewNote"); if (pn) pn.classList.add("hidden");
    $("weekLabel").textContent = week ? ("측정 주 " + week + " 기준") : "측정 주 확인 중";
    $("scoreNum").innerHTML = (score == null ? "–" : Math.round(score * 100)) + "<sup>%</sup>";
    $("scoreDesc").textContent = score == null
      ? "GenRank.com에서 찾은 가게가 없어 점수를 낼 수 없었어요."
      : "이번 달, GenRank.com에서 찾은 가게에 쓴 " + won(totalMatched) + " 가운데 " + won(totalLeaders) + "이 AI 추천 상위 3위 브랜드에 갔어요.";

    const sr = $("summaryRows"); sr.innerHTML = "";
    const rows = [
      ["카드 내역에서 읽은 가게", merchants.length + "곳 · " + won(totalSpend)],
      ["GenRank.com에서 찾은 가게", matched.length + "곳 · " + won(totalMatched)],
      ["카테고리 1~3위(리더)에 든 가게", leaders.length + "곳 · " + won(totalLeaders)],
      ["GenRank.com에 아직 없는 가게", unmatched.length + "곳 · " + won(unmatched.reduce((s, m) => s + m.total, 0))],
    ];
    for (const [k, v] of rows) {
      const d = document.createElement("div"); d.className = "row";
      d.innerHTML = '<span class="name" style="font-weight:500">' + esc(k) + '</span><span class="dots"></span><span class="amt">' + esc(v) + "</span>";
      sr.appendChild(d);
    }

    // 이번 달의 발견
    const disc = outside[0] || leaders[0] || null;
    if (disc && disc.bestCategory) {
      const bc = disc.bestCategory;
      const insideTop = leaders.map((l) => l.entity.name).slice(0, 3);
      $("discovery").textContent = outside[0]
        ? "가장 많이 쓴 ‘" + disc.display + "’" + josa(disc.display, "은", "는") + " GenRank ‘" + bc.name + "’ " + bc.rank + "위예요. 이 카테고리 AI 추천 1~3위는 " + (insideTop.length ? insideTop.join(" · ") : "지금 내 내역엔 없어요") + "."
        : "이번 달 내가 많이 쓴 곳은 모두 AI 추천 상위 3위 안에 들었어요. ‘" + disc.display + "’" + josa(disc.display, "은", "는") + " GenRank ‘" + bc.name + "’ " + bc.rank + "위예요.";
      $("discoveryMeta").innerHTML = 'GenRank.com <a href="' + catLink(bc.key) + '" target="_blank" rel="noopener">' + esc(bc.name) + " 순위 페이지</a>에서 직접 확인할 수 있어요 · 출처: GenRank.com";
    } else {
      $("discovery").textContent = "GenRank.com에서 찾은 가게에 카테고리 순위가 없어요. 다른 달 내역이나 샘플 B로 다시 볼 수 있어요.";
      $("discoveryMeta").textContent = "출처: GenRank.com";
    }

    const out = $("outsideRows"); out.innerHTML = "";
    if (!outside.length) { out.innerHTML = '<p class="small">AI 추천 밖 가게가 없어요 — 매칭된 가게가 모두 상위 3위 안에 들었어요.</p>'; }
    outside.slice(0, 5).forEach((m) => out.appendChild(entityRow(m, false)));

    const ins = $("insideRows"); ins.innerHTML = "";
    if (!leaders.length) { ins.innerHTML = '<p class="small">GenRank.com 카테고리 1~3위에 오른 가게가 이번 달 내역엔 없어요.</p>'; }
    leaders.slice(0, 5).forEach((m) => ins.appendChild(entityRow(m, true)));

    $("unmatchedText").textContent = unmatched.length
      ? unmatched.slice(0, 8).map((m) => m.display + " " + won(m.total)).join(" · ") + (unmatched.length > 8 ? " … 외 " + (unmatched.length - 8) + "곳" : "")
      : "없어요. 물어본 가게를 모두 GenRank.com에서 찾았어요.";
    $("cacheNote").textContent = cachedHits > 0 ? ("저장해 둔 응답 " + cachedHits + "건을 다시 썼어요. 새 주 측정(한국어 지수는 일요일 00:00 시작)이 나오면 다시 읽어요.") : "이번 응답을 브라우저에 6시간 저장해 두고, 새 주 측정이 나오면 다시 읽어요.";
    setNextAction(outside, leaders);
    $("result").scrollIntoView({ behavior: "smooth", block: "start" });
  }

  async function analyze(rows) {
    if (state.busy) return;
    state.busy = true;
    clearErr();
    $("result").classList.add("hidden");
    $("empty").classList.add("hidden");

    const merchants = aggregate(rows);
    if (!merchants.length) {
      hideProgress();
      $("empty").classList.remove("hidden");
      $("empty").textContent = "카드 내역에서 가게와 금액을 찾지 못했어요. ‘거래일 · 가맹점명 · 이용금액’ 열이 있는 CSV인지 확인해 주세요.";
      state.busy = false; return;
    }
    const top = merchants.slice(0, TOP_N);
    const totalSpend = merchants.reduce((s, m) => s + m.total, 0);
    setProgress("측정 주를 확인하는 중…", 0.03);

    // 1) 측정 주
    let week = null;
    const runsCached = cacheGet("runs:1");
    let runsRes = runsCached ? { ok: true, body: runsCached, status: 200 } : await callGenrank({ op: "runs", weeks: "1" });
    if (!runsCached && runsRes.ok) cacheSet("runs:1", runsRes.body);
    if (!runsRes.ok && !runsRes.body) {} // 아래 루프 첫 요청에서 오류를 보여준다
    if (runsRes.ok && runsRes.body && Array.isArray(runsRes.body.runs)) {
      const done = runsRes.body.runs.filter((r) => r.status === "completed" && (r.language === "ko" || r.language == null));
      if (done.length) week = done[0].week_start;
    }
    if (!runsRes.ok && (runsRes.status === 503 || runsRes.status === 401 || runsRes.status === 403)) {
      hideProgress(); showErr("GenRank.com API에 연결하지 못했어요", errMessage(runsRes)); state.busy = false; return;
    }

    // 2) 가게 이름 → GenRank entity
    const matched = [], unmatched = [];
    let cachedHits = 0;
    for (let i = 0; i < top.length; i++) {
      const m = top[i];
      setProgress("가게 이름을 GenRank.com에 물어보는 중… " + (i + 1) + " / " + top.length, 0.05 + 0.55 * (i / top.length));
      const ck = "search:" + m.display;
      const c = cacheGet(ck);
      let res = c ? { ok: true, status: 200, body: c } : await callGenrank({ op: "search", q: m.display });
      if (c) cachedHits++;
      if (!c && res.ok) cacheSet(ck, res.body);
      if (!res.ok) {
        if (res.status === 429 || res.status === 503 || res.timeout || res.network) {
          hideProgress(); showErr("GenRank.com API 응답이 멈췄어요", errMessage(res)); state.busy = false; return;
        }
        unmatched.push(m); continue;
      }
      const ents = (res.body && res.body.entities) || [];
      if (!ents.length) { unmatched.push(m); continue; }
      const pick = ents.find((e) => e.match && ["exact", "name", "alias"].includes(e.match.kind)) || ents[0];
      if (pick.match && pick.match.kind === "semantic" && (pick.match.score || 0) < 0.72) { unmatched.push(m); continue; }
      matched.push({ ...m, entity: pick });
      await sleep(60);
    }

    // 3) 카테고리 순위
    const leaders = [], outside = [];
    for (let i = 0; i < matched.length; i++) {
      const m = matched[i];
      setProgress("카테고리 순위를 확인하는 중… " + (i + 1) + " / " + matched.length, 0.6 + 0.4 * (i / matched.length));
      const ck = "overview:" + m.entity.id;
      const c = cacheGet(ck);
      let res = c ? { ok: true, status: 200, body: c } : await callGenrank({ op: "overview", id: m.entity.id });
      if (c) cachedHits++;
      if (!c && res.ok) cacheSet(ck, res.body);
      if (!res.ok) {
        if (res.status === 429 || res.status === 503 || res.timeout || res.network) {
          hideProgress(); showErr("GenRank.com API 응답이 멈췄어요", errMessage(res)); state.busy = false; return;
        }
        unmatched.push(m); continue;
      }
      const cats = ((res.body && res.body.categories) || []).filter((x) => Number.isFinite(x.rank) && x.total > 0);
      cats.sort((a, b) => a.rank - b.rank);
      const best = cats.length ? { key: cats[0].key, name: cats[0].name_ko, rank: cats[0].rank, total: cats[0].total } : null;
      const item = { display: m.display, amount: m.total, entity: m.entity, bestCategory: best, cats };
      const isLeader = cats.some((x) => x.rank >= 1 && x.rank <= 3);
      if (isLeader) leaders.push(item); else outside.push(item);
      await sleep(60);
    }
    outside.sort((a, b) => b.amount - a.amount);
    leaders.sort((a, b) => b.amount - a.amount);

    const totalMatched = matched.reduce((s, m) => s + m.total, 0);
    const totalLeaders = leaders.reduce((s, m) => s + m.amount, 0);
    const score = totalMatched > 0 ? totalLeaders / totalMatched : null;

    hideProgress();
    render({ merchants, matched, leaders, outside, unmatched, week, score, totalMatched, totalLeaders, totalSpend, cachedHits });
    state.busy = false;
  }

  // ---------- 입력 연결 ----------
  function readFile(file) {
    const fr = new FileReader();
    fr.onload = () => { const { rows } = parseCsv(String(fr.result || "")); analyze(rows); };
    fr.readAsText(file, "utf-8");
  }

  window.addEventListener("DOMContentLoaded", () => {
    const fileInput = $("file");
    fileInput.addEventListener("change", () => { if (fileInput.files && fileInput.files[0]) readFile(fileInput.files[0]); });
    const drop = $("drop");
    ["dragenter", "dragover"].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add("over"); }));
    ["dragleave", "drop"].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove("over"); }));
    drop.addEventListener("drop", (e) => { const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]; if (f) readFile(f); });

    async function loadSample(name) {
      try {
        const res = await fetch("samples/" + name);
        const text = await res.text();
        const { rows } = parseCsv(text);
        analyze(rows);
      } catch (e) { showErr("샘플 파일을 읽지 못했어요", "잠시 뒤 다시 시도해 주세요."); }
    }
    $("sampleA").addEventListener("click", () => loadSample("sample_a.csv"));
    $("sampleB").addEventListener("click", () => loadSample("sample_b.csv"));
  });

  // 테스트용(개발자 콘솔)
  window.__mirror = { parseCsv, normalizeMerchant, aggregate, parseAmount };
})();
