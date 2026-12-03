// 하나더 기말 모형 — 할당 모형(OR) 문서 수정본 구현
// ---------------------------------------------------------------
// 배정 단위: 판매상품 한 건 ↔ 구매 요청 한 건 (수정본 2차)
// 결정변수 x_ij = 1 이면 판매상품 i 를 구매 요청 j 에 배정
// 목적함수  max Z = Σ_i Σ_j M_ij x_ij
// C1  Σ_j x_ij ≤ 1                (판매상품 한 건당 최대 한 번)
// C2  Σ_i x_ij ≤ 1                (구매 요청 한 건당 최대 한 번 — 같은 구매자의 콜라·우유 요청은 각각 배정 가능)
// C3  x_ij ≤ A_ij                  (상품·계정 G, 판매 상태 S, 예산 p_i(τ) ≤ v_j, 거래시간 H)
// 입력값 검증  e_i−r_i>0, c_i^S−a_i^S>0, v_j>0, c_j^B−a_j^B>0 을 못 지키면 계산에서 제외
// C4  x_ij ∈ {0,1}
//
// 적합도 (문서 4장)
//   P = max(0, 1 − 0.5·p_i(τ)/v_j)
//   D = 1.5 / (1.5 + d_ij)                    (멀어도 0 이 되지 않음)
//   T = ℓ_ij / (c_j^B − a_j^B)                (겹친 시간 ÷ 구매자의 전체 가능시간)
//   R = 판매자 평균 별점 / 5                  (평가가 없으면 0.5 로 둠 — 문서에 정의가 없어 구현에서 정함)
//   U = 긴급도 / 5
//   M_ij = 100 Σ_k w_jk · 항목_k             (w_j: 구매자가 정한 우선순위에 30·25·20·15·10%)
//
// 풀이: '구매 요청 × 판매상품' 점수표에서 1:1 최대 가중 매칭을 구하면 원래 모형의 최적해입니다.
// 이분 그래프 할당이므로 CPLEX 대신 헝가리안 알고리즘으로 정확한 최적해를 구합니다.
// ---------------------------------------------------------------
import { hungarianMax } from './assignment.js'
import { distanceKm, currentPrice, weightsFromPriority, MODEL } from './matching.js'

export const FINAL_FACTORS = ['P', 'D', 'T', 'R', 'U']
const clamp = (n, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, n))
const ms = v => new Date(v).getTime()

export function finalDistance(km) { return 1.5 / (1.5 + Math.max(0, km)) }
export function finalRating(avg, count) { return count > 0 ? clamp(Number(avg) / 5) : 0.5 }

// 거래 가능시간 겹침 ℓ_ij (시간 단위) — 수정본 4장
//   ℓ_ij = max(0, min(c_i^S, c_j^B) − max(a_i^S, a_j^B))
// 한 시각에서만 맞닿으면 0 → H_ij = 0
export function overlapHours(product, request) {
  const start = Math.max(ms(product.available_from), ms(request.available_from))
  const end = Math.min(ms(product.available_until), ms(request.available_until))
  return Math.max(0, (end - start) / 3600000)
}

// 입력값 검증 — 수정본 4장. 0으로 나누는 계산을 막기 위해 조건을 못 지키면 매칭 계산에서 뺍니다.
//   e_i − r_i > 0 (전체 판매기간),  c_i^S − a_i^S > 0 (판매자 가능시간)
export function validProduct(product) {
  return ms(product.expires_at) - ms(product.created_at) > 0 && ms(product.available_until) - ms(product.available_from) > 0
}
//   v_j > 0 (최대 구매가격),  c_j^B − a_j^B > 0 (구매자 가능시간)
export function validRequest(request) {
  return Number(request.max_budget) > 0 && ms(request.available_until) - ms(request.available_from) > 0
}

// C3: 거래 가능 여부 A_ij = G·S·(p_i(τ) ≤ v_j)·H — 수정본의 네 조건
export function feasible(product, request, now = Date.now()) {
  if (!validProduct(product) || !validRequest(request)) return false        // 입력값 검증
  if (product.product_key !== request.product_key) return false            // G: 상품 코드
  if (product.seller_id === request.buyer_id) return false                 // G: 다른 계정
  if (product.status !== 'active' || ms(product.expires_at) <= now) return false // S: 판매 중 · 유통기한
  if (currentPrice(product, now) > Number(request.max_budget)) return false // C3-3 예산
  return overlapHours(product, request) > 0                               // H: 거래시간
}

export function finalFactors(product, request, sellerRating = {}, now = Date.now()) {
  const price = currentPrice(product, now)
  const km = distanceKm(+product.latitude, +product.longitude, +request.latitude, +request.longitude)
  const buyerWindowH = (ms(request.available_until) - ms(request.available_from)) / 3600000   // validRequest 로 양수 보장
  return {
    price, km,
    P: clamp(1 - 0.5 * price / Number(request.max_budget)),
    D: finalDistance(km),
    T: clamp(overlapHours(product, request) / buyerWindowH),
    R: finalRating(sellerRating.avg, sellerRating.count),
    U: clamp(Number(request.urgency) / 5)
  }
}

export function scoreWith(factors, weights) {
  return Math.round(100 * FINAL_FACTORS.reduce((s, k) => s + weights[k] * factors[k], 0) * 100) / 100
}
// 배정용: 구매자 우선순위 가중치 / 판매자 화면 표시용: 기본 가중치
export const personalScore = (f, request) => scoreWith(f, weightsFromPriority(request?.priority))
export const defaultScore = f => scoreWith(f, MODEL.weights)

// 구매자 화면 카드용
export function finalProductResult(product, request, now = Date.now()) {
  if (!product || !request || !feasible(product, { ...request, buyer_id: request.buyer_id }, now)) return null
  const f = finalFactors(product, request, { avg: product.seller_rating_avg, count: product.seller_rating_count }, now)
  return { ...product, price: f.price, km: f.km, factors: f, score: personalScore(f, request), timeOverlap: true, feasible: true }
}
export function finalRankProducts(products, request, userId, now = Date.now()) {
  return products.filter(p => p.seller_id !== userId).map(p => finalProductResult(p, { ...request, buyer_id: request.buyer_id ?? userId }, now)).filter(Boolean).sort((a, b) => b.score - a.score)
}

// pairs: [{ product_id, seller_id, request_id, buyer_id, score }] — score 는 개인화 점수 M_ij
export function solveAssignment(pairs) {
  const requests = [...new Set(pairs.map(p => p.request_id))]
  const products = [...new Set(pairs.map(p => p.product_id))]
  const ri = new Map(requests.map((r, i) => [r, i])), pi = new Map(products.map((p, i) => [p, i]))
  const W = requests.map(() => products.map(() => null))
  const pair = requests.map(() => products.map(() => null))
  for (const p of pairs) {
    const r = ri.get(p.request_id), c = pi.get(p.product_id)
    if (W[r][c] == null || p.score > W[r][c]) { W[r][c] = p.score; pair[r][c] = p }   // 같은 쌍이 두 번 오면 높은 점수
  }
  const chosen = requests.length && products.length ? hungarianMax(W).map(([r, c]) => pair[r][c]) : []
  return summarize('전체 최적 배정', chosen, requests.length, products.length)
}

// 비교용: 점수 높은 쌍부터 순차 배정 (문서 7장의 '최고점부터 순차 배정')
export function solveGreedy(pairs) {
  const usedR = new Set(), usedP = new Set(), chosen = []
  for (const p of [...pairs].sort((a, b) => b.score - a.score)) {
    if (usedR.has(p.request_id) || usedP.has(p.product_id)) continue
    usedR.add(p.request_id); usedP.add(p.product_id); chosen.push(p)
  }
  const requests = new Set(pairs.map(p => p.request_id)).size, products = new Set(pairs.map(p => p.product_id)).size
  return summarize('최고점부터 순차 배정', chosen, requests, products)
}

function summarize(method, chosen, requestCount, productCount) {
  return {
    method, pairs: chosen, matched: chosen.length, requestCount, productCount,
    total: Math.round(chosen.reduce((s, p) => s + p.score, 0) * 100) / 100,
    byProduct: new Map(chosen.map(p => [p.product_id, p])),
    byRequest: new Map(chosen.map(p => [p.request_id, p]))
  }
}
