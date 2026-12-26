# 소비 거울 — 내 지출은 AI 추천을 얼마나 닮았나

GenRank.com 개발·영상 공모전 2027 · **개발 트랙** 출품작 (작성 2026-12-26)

**배포 주소**: https://sobi-mirror.pages.dev · **저장소**: https://github.com/qkrwlstjd1418-dotcom/sobi-mirror · **실데이터 화면**: `live_deploy_check.png`

이번 달 카드 내역 CSV를 브라우저에 끌어다 놓으면, 내가 돈을 쓴 가게 중 **GenRank.com의 AI 추천 상위 3위 브랜드가 몇 곳인지**, AI가 추천하지 않은 곳에 **얼마를 썼는지** 한 장으로 보여 주는 웹앱입니다.
CSV 파일은 **브라우저 안에서만** 읽고 서버로 보내지 않습니다. 서버로 나가는 요청은 가게 이름을 GenRank.com API에 물어보는 것뿐입니다.

> 순위는 품질·판매 순위가 아니라 AI 답변에 이름이 오른 빈도로 매긴 GenRank.com의 점수입니다. **출처: GenRank.com**

---

## 1. 쓰는 사람과 여는 순간

- **누가**: 월말 일요일 저녁 9시, 카드 앱에서 내려받은 이번 달 내역 CSV를 손에 든 20~40대 직장인.
- **첫 화면 한 줄**: “이번 달 카드 내역을 넣으면 AI 추천과 얼마나 닮았는지 보여 드려요.”
- **결과 한 줄**: “이번 달, GenRank.com에서 찾은 가게에 쓴 240,300원 가운데 41%가 AI 추천 상위 3위 브랜드에 갔어요.”

## 2. 무엇을 보여 주는가

| 화면 | 내용 |
|---|---|
| AI 추천 닮은 소비 점수 | GenRank.com 카테고리 **1~3위**에 오른 가게에 쓴 금액 ÷ GenRank.com에서 찾은 가게에 쓴 금액 (%) |
| 이번 달의 발견 | 가장 많이 쓴 ‘추천 밖’ 가게의 카테고리 순위 + 그 카테고리 AI 추천 1~3위. GenRank.com 순위 페이지로 바로 가는 링크 |
| AI 추천 밖에서 많이 쓴 곳 상위 5곳 | 가게 · 금액 · GenRank 카테고리 순위(`12위 / 48곳`) · GenRank.com 가게 페이지 링크 |
| AI가 추천한 상위 브랜드에 쓴 곳 | 1~3위 안에 든 가게 · 금액 · 순위 |
| GenRank.com에 아직 없는 가게 | 매칭되지 않은 가게 이름과 금액 |

모든 카드에 **측정 주**(한국어 지수는 일요일 00:00 KST 시작)를 표시하고, 응답을 브라우저(localStorage 6시간)·서버(엣지 캐시)에 저장해 두고, 새 주 측정이 나오면 다시 읽습니다.

## 3. 쓴 GenRank.com API 경로 (API v2, `https://www.genrank.com/api/v2`)

모든 요청에 `language=ko`, 인증은 `Authorization: Bearer $GENRANK_API_KEY` — **서버 환경변수에만** 있고 저장소·화면에는 없습니다.

| 용도 | 경로 | 호출 시점 |
|---|---|---|
| 측정 주 | `GET /runs?language=ko&weeks=1` | 분석 시작 때 1회 |
| 가게 이름 찾기 | `GET /entities/search?language=ko&limit=5&q=…` | 금액 상위 12곳 (가게당 1회) |
| 가게의 카테고리 순위 | `GET /entities/{id}/overview?language=ko` → `categories[].rank / total` | 찾은 가게당 1회 |
| 카테고리 순위 페이지(SSR) | `GET /categories/{key}?language=ko`, `GET /categories/{key}/rankings?language=ko&limit=20` | `/c/{key}` 페이지 열 때 |

- 한도 보호: 한 번 분석에 최대 1 + 12 + 12 = **25회** 호출(개발 트랙 키 한도 30/분·1,000/일 안). 같은 질문은 서버 캐시(6시간)와 브라우저 캐시(6시간)가 흡수합니다.
- API 키는 [genrank.com/api-key](https://www.genrank.com/api-key)에서 Google 로그인 → (한국어 화면은) 문자 확인 → 무료 발급. **개발 트랙 참가 등록을 마치면 한도가 30/분·1,000/일·10,000/월로 올라갑니다.**

## 4. 실행 방법

### 로컬 (Python 3 표준 라이브러리만)

```bash
export GENRANK_API_KEY=grk_...        # 없으면 화면에 "API 키 설정 필요" 안내가 나옵니다
python3 server.py --port 8787
# 브라우저에서 http://127.0.0.1:8787
```

- `GET /api/genrank?op=search|overview|runs|rankings…` → GenRank.com API v2 프록시 (`server.py`가 같은 동작을 로컬에서 제공)
- `GET /c/<key>` → 카테고리 SSR 페이지
- 정적 파일: `index.html`, `style.css`, `app.js`, `samples/`, `og.png`

### Cloudflare Pages (무료)

```bash
# 1) 프로젝트 만들기(최초 1회)
npx wrangler pages project create sobi-mirror --production-branch main
# 2) 키는 환경변수가 아니라 secret으로
npx wrangler pages secret put GENRANK_API_KEY --project-name sobi-mirror
# 3) 배포 (현재 폴더)
npx wrangler pages deploy . --project-name sobi-mirror
```

- `functions/api/genrank.js` — API 프록시(엣지 캐시 포함)
- `functions/c/[key].js` — `/c/{key}` 카테고리별 SSR 페이지(title·meta description·og:image·canonical 포함)
- 배포 후 `https://<도메인>/c/<카테고리 key>`가 카테고리별 주소가 됩니다(첫 화면 하단 설명의 카테고리 링크도 `https://www.genrank.com/ko-kr/c/{key}`로 연결).
- `index.html`의 `og:image`·`canonical`과 `/c/{key}`의 `og:image`는 배포 도메인 절대 URL(`https://sobi-mirror.pages.dev/...`)이고, `sitemap.xml`에 `/`와 카테고리 페이지(`/c/places-cafes`, `/c/products-food-coffee`, …)를 넣었습니다. 카테고리 key는 GenRank.com API v2의 `categories[].key`입니다(예: 카페는 `places-cafes`).

#### Node 없이 배포 (Direct Upload · advanced mode)

Node·wrangler 없이 Python 3 표준 라이브러리만으로도 같은 Cloudflare Pages에 배포합니다.
Pages Direct Upload API는 `functions/` 파일 기반 라우팅을 빌드하지 않으므로, `tools/build_pages.py`가
`functions/api/genrank.js`와 `functions/c/[key].js`를 Pages의 advanced mode `_worker.js` 하나로 묶어 `dist/`를 만듭니다.

```bash
python3 tools/build_pages.py                                         # dist/ + _worker.js 생성 (의존성 없음)
CF_ACCOUNT_ID=... CF_API_TOKEN=... GENRANK_API_KEY=... python3 tools/deploy_pages.py --set-key   # secret_text 로 (부분 PATCH)
CF_ACCOUNT_ID=... CF_API_TOKEN=... python3 tools/deploy_pages.py --deploy                        # production 배포 (branch main)
```

토큰·키는 환경변수로만 받고 어디에도 출력하지 않으며, 저장소에 넣지 않습니다.

### 오류 처리 3종 (화면 문구)

- **빈 결과**: “카드 내역에서 가게와 금액을 찾지 못했어요…” / 매칭 0곳이면 점수 대신 안내 문장
- **느린 응답**: 9초 타임아웃 → “GenRank.com API가 늦게 답하고 있어요. 잠시 뒤 다시 시도해 주세요”
- **API 오류**: 401(키 없음·만료) · 429(RATE_LIMITED / QUOTA_EXCEEDED + `retry_after_seconds` 안내) · 503(준비 중) · 403

## 5. 파일 설명

```
index.html                  첫 화면 (제목·설명·og 메타, 접근성)
style.css                   영수증 흑백 팔레트 — 종이/검정/도장 빨강 한 색
app.js                      CSV 파싱(브라우저) · 가게 이름 정규화 · API 호출 · 계산 · 렌더
functions/api/genrank.js    Cloudflare Pages Function — GenRank.com API v2 프록시 + 엣지 캐시
functions/c/[key].js        카테고리별 SSR 페이지 (/c/{key})
server.py                   로컬 개발 서버 (같은 API·같은 SSR)
samples/sample_a.csv        샘플 카드 내역 A (**가짜 데이터**)
samples/sample_b.csv        샘플 카드 내역 B (**가짜 데이터**)
og.png                      공유 그림 (1200×630)
robots.txt                  검색 크롤러 허용 + sitemap.xml 안내
sitemap.xml                 / 와 카테고리 페이지(/c/<key>) 목록
tools/build_pages.py        dist/ + _worker.js 빌드 (Direct Upload용)
tools/deploy_pages.py       Cloudflare Pages Direct Upload 배포기 (토큰은 환경변수로만)
live_deploy_check.png       실배포 화면 (샘플 A · 실 GenRank.com API 응답)
```

## 6. 디자인 규칙 (심사 기준 '디자인과 만듦새')

- 영수증 흑백 팔레트(`#f4f2ed` 종이 / `#171614` 잉크 / `#b5321f` 도장 한 색). 보라·파랑 그라데이션, 이모지, 카드 격자, 유리 상자 없음.
- 숫자 하나(점수 %)를 가장 크게, 나머지는 영수증 줄처럼 점선 리더로 정렬.
- 문구는 이 서비스에 맞게 구체적으로: “이번 달, GenRank.com에서 찾은 가게에 쓴 …원 가운데 …원이 AI 추천 상위 3위 브랜드에 갔어요.”
- 560px 이하에서 점수 크기·여백을 줄여 모바일에서도 한 화면에 들어옵니다.

## 7. AI 사용 범위 (제출 시 기재)

- AI 코딩 도구로 코드 초안을 작성했고, 구조·문구·디자인 토큰(팔레트·타입 스케일)은 직접 정했습니다.
- 데이터는 GenRank.com API v2 실응답만 사용하며, 화면에 지어낸 순위·점수는 없습니다.
- 외부 라이브러리·폰트·이미지 없음(브라우저 기본 폰트·직접 그린 `og.png`).

## 8. 진행 상태 (2026-12-26 14:10)

- ✅ **참가 등록·API 키 발급** — 개발 트랙 API 키를 서버 secret `GENRANK_API_KEY`로만 저장(저장소·화면에 없음)
- ✅ **배포** — https://sobi-mirror.pages.dev (Cloudflare Pages · production · `main`)
- ✅ **실데이터 검증** — 샘플 A로 측정 주 2026-12-20 · 48% · 추천 밖 상위 5곳 · 추천 1~3위 4곳 · GenRank.com 출처 링크 확인 (`live_deploy_check.png`)
- ✅ **GitHub 공개 저장소** — https://github.com/qkrwlstjd1418-dotcom/sobi-mirror
- ⏳ **시연 영상** (`DEMO_SCRIPT.md` → YouTube 공개) · **소개 글** · 공모전 **작품 제출**
