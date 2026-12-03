import test from 'node:test'
import assert from 'node:assert/strict'
import { finalDistance, finalRating, finalFactors, feasible, overlapHours, validProduct, validRequest, scoreWith, personalScore, defaultScore, solveAssignment, solveGreedy } from '../src/lib/finalModel.js'
import { currentPrice, weightsFromPriority, seededRandom } from '../src/lib/matching.js'

const H = 3600000, t0 = new Date('2026-11-29T00:00:00Z').getTime(), iso = h => new Date(t0 + h * H).toISOString()
const product = { id:'p', seller_id:'s', product_key:'milk_1l', status:'active', quantity:1, original_price:5000, min_price:1000,
  created_at: iso(-10), expires_at: iso(10), available_from: iso(17), available_until: iso(19), latitude:37.4486, longitude:126.653 }
const request = { id:'r', buyer_id:'b', product_key:'milk_1l', quantity:1, max_budget:4000, urgency:4,
  available_from: iso(18), available_until: iso(20), latitude:37.4486, longitude:126.653 }

test('문서 4장: 판매기간 절반이면 5,000→1,000원 상품의 현재가 3,000원', () => assert.equal(currentPrice(product, t0), 3000))
test('문서 P: 예산 4,000 · 현재가 3,000 → 0.625', () => assert.equal(finalFactors(product, request, {}, t0).P, 0.625))
test('문서 D: 1.5km 0.5 · 3km 0.333 · 5km 0.231', () => {
  assert.equal(finalDistance(1.5), 0.5); assert.ok(Math.abs(finalDistance(3) - 1/3) < 1e-12); assert.ok(Math.abs(finalDistance(5) - 0.2308) < 1e-4)
})
test('문서 T: 판매자 17~19시 · 구매자 18~20시 → 0.5', () => assert.equal(finalFactors(product, request, {}, t0).T, 0.5))
test('문서 R: 평점 4.5 → 0.9, 평가 없음 → 0.5', () => { assert.equal(finalRating(4.5, 3), 0.9); assert.equal(finalRating(0, 0), 0.5) })
test('U: 긴급도 4 → 0.8', () => assert.equal(finalFactors(product, request, {}, t0).U, 0.8))

test('C3: 예산 초과 쌍은 배정 불가, 가격이 내려가면 가능', () => {
  const p = { ...product, created_at: iso(-1), expires_at: iso(19) }   // 아직 거의 5,000원
  assert.equal(feasible(p, request, t0), false)
  assert.equal(feasible(p, request, t0 + 15 * H), true)
})
test('C3: 거래시간이 맞닿기만 하면(겹침 0) 배정 불가', () => {
  assert.equal(feasible(product, { ...request, available_from: iso(19), available_until: iso(21) }, t0), false)
})
test('C3: 같은 계정·다른 상품·판매 종료 배정 불가', () => {
  assert.equal(feasible(product, { ...request, buyer_id: 's' }, t0), false)
  assert.equal(feasible(product, { ...request, product_key: 'banana' }, t0), false)
  assert.equal(feasible({ ...product, status: 'reserved' }, request, t0), false)
})

test('수정본 ℓ_ij: 매칭 시각과 관계없이 두 가능시간 구간의 겹친 길이', () => {
  assert.equal(overlapHours(product, request), 1)
  assert.equal(finalFactors(product, request, {}, t0 + 18.5 * H).T, 0.5)   // 시간이 지나도 T 는 그대로
})
test('수정본 입력값 검증: 판매기간·판매자/구매자 가능시간·예산이 양수가 아니면 제외', () => {
  assert.equal(validProduct(product), true); assert.equal(validRequest(request), true)
  assert.equal(feasible({ ...product, expires_at: product.created_at }, request, t0 - 11 * H), false)        // e_i − r_i = 0
  assert.equal(feasible({ ...product, available_until: product.available_from }, request, t0), false)      // c_i^S − a_i^S = 0
  assert.equal(feasible(product, { ...request, max_budget: 0 }, t0), false)                                  // v_j = 0
  assert.equal(feasible(product, { ...request, available_until: request.available_from }, t0), false)      // c_j^B − a_j^B = 0
})
test('수정본 A_ij 는 네 조건(G·S·예산·H)만 본다 — 수량은 조건이 아님', () => {
  assert.equal(feasible({ ...product, quantity: 1 }, { ...request, quantity: 3 }, t0), true)
})

test('가중치: 구매자가 평점을 1순위로 올리면 R 비중 30%', () => {
  assert.equal(weightsFromPriority(['R','P','D','T','U']).R, 0.30)
  const f = { P: 0.5, D: 0.5, T: 0.5, R: 1, U: 0.5 }
  assert.ok(personalScore(f, { priority: ['R','P','D','T','U'] }) > defaultScore(f))
})

test('문서 7장 예시: 순차 155점 vs 최적 182점', () => {
  const pairs = [
    { product_id: '1', buyer_id: 'A', request_id: 'a', score: 95 }, { product_id: '1', buyer_id: 'B', request_id: 'b', score: 90 },
    { product_id: '2', buyer_id: 'A', request_id: 'a', score: 92 }, { product_id: '2', buyer_id: 'B', request_id: 'b', score: 60 }]
  assert.equal(solveGreedy(pairs).total, 155)
  const opt = solveAssignment(pairs)
  assert.equal(opt.total, 182)
  assert.equal(opt.byProduct.get('1').buyer_id, 'B'); assert.equal(opt.byProduct.get('2').buyer_id, 'A')
})

test('C2(수정본 2차): 구매 요청 한 건당 최대 한 번 — 같은 구매자의 콜라·우유 요청은 각각 배정', () => {
  const pairs = [
    { product_id: 'milk', buyer_id: 'A', request_id: 'a-milk', score: 70 },
    { product_id: 'cola', buyer_id: 'A', request_id: 'a-cola', score: 80 },
    { product_id: 'milk', buyer_id: 'B', request_id: 'b-milk', score: 50 }]
  const opt = solveAssignment(pairs)
  assert.equal(opt.pairs.filter(p => p.buyer_id === 'A').length, 2)
  assert.equal(opt.total, 150)                          // A-milk 70 + A-cola 80
  assert.equal(opt.byRequest.get('a-cola').product_id, 'cola')
  assert.equal(opt.byRequest.has('b-milk'), false)
  assert.equal(opt.requestCount, 3)
})
test('C2: 한 요청에 상품이 여러 개 맞아도 한 건만', () => {
  const pairs = [{ product_id: 'p1', buyer_id: 'A', request_id: 'a', score: 90 }, { product_id: 'p2', buyer_id: 'A', request_id: 'a', score: 80 }]
  assert.equal(solveAssignment(pairs).matched, 1); assert.equal(solveAssignment(pairs).total, 90)
})

// 완전탐색: 각 쌍을 고르거나 말거나, C1·C2 를 지키는 모든 조합 중 최대
function brute(pairs) {
  let best = 0
  const go = (k, usedP, usedB, acc) => {
    if (k === pairs.length) { best = Math.max(best, acc); return }
    go(k + 1, usedP, usedB, acc)
    const p = pairs[k]
    if (!usedP.has(p.product_id) && !usedB.has(p.request_id))
      go(k + 1, new Set([...usedP, p.product_id]), new Set([...usedB, p.request_id]), acc + p.score)
  }
  go(0, new Set(), new Set(), 0); return best
}
test('무작위 200개: 수정본 모형(요청 단위 x_ij + C1·C2)의 완전탐색 최적값과 같다', () => {
  const rand = seededRandom(99)
  for (let t = 0; t < 200; t++) {
    const pairs = []
    const nb = 1 + Math.floor(rand() * 4), np = 1 + Math.floor(rand() * 4)
    for (let b = 0; b < nb; b++) for (let r = 0; r < 1 + Math.floor(rand() * 2); r++) for (let p = 0; p < np; p++)
      if (rand() < 0.6) pairs.push({ product_id: 'p' + p, buyer_id: 'b' + b, request_id: `b${b}r${r}`, score: 1 + Math.floor(rand() * 100) })
    if (pairs.length > 14) pairs.length = 14
    assert.equal(solveAssignment(pairs).total, brute(pairs), JSON.stringify(pairs))
  }
})
