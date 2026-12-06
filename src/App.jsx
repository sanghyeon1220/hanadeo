import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  ArrowRight, ArrowUpRight, BadgeCheck, Check, CheckCircle2, ChevronDown, Clock3, Download, Share,
  Compass, HeartHandshake, Info, Leaf, LocateFixed, LogIn, LogOut, MapPin,
  Menu, MessageCircle, Package, Plus, Search, ShieldCheck, ShoppingBag, SlidersHorizontal,
  Sparkles, Star, Tag, TrendingDown, UserRound, Wallet, X, Zap
} from 'lucide-react'
import { CATALOG, MEETUP_SPOTS, BUYER_ORIGINS, TRADE_METHODS, CONDITIONS, findItem, findSpot, KRW } from './data/catalog'
import { currentPrice, hoursLeft, saleTimeLeft, matchingResult, rankProducts, topBuyers, reliability, MODEL, FACTORS, FACTOR_LABELS, DEFAULT_PRIORITY, RANK_WEIGHTS, buyerConfig, isValidPriority } from './lib/matching'
import { supabase, HAS_SUPABASE, imageUrl } from './lib/supabase'
import PriorityPicker, { BUYER_FACTOR_LABELS } from './PriorityPicker'
import { authErrorMessage } from './lib/authErrors'
import { NoticeBar, RateModal, ChatPanel, useStoredMap } from './TradeExtras'
import { finalProductResult, finalRankProducts, solveAssignment, solveGreedy } from './lib/finalModel'

const MODES = [
  { key: 'top3', label: '기존 TOP 3 추천', desc: '판매자가 점수 상위 구매자 3명 중에서 직접 고르는 방식 (5요인 점수 · 반경 1.5km 컷)' },
  { key: 'final', label: '기말 최적 배정', desc: '모든 판매상품과 구매요청을 한꺼번에 보고 전체 점수 합이 가장 큰 1:1 배정을 계산 (할당 모형 · 헝가리안)' }
]
function ModeSwitch({ mode, onChange }) {
  const cur = MODES.find(m => m.key === mode) ?? MODES[0]
  return <div className="algo-switch"><span className="mode-label">매칭 방식</span><div className="mode-buttons" role="radiogroup" aria-label="매칭 방식">{MODES.map(m => <button key={m.key} type="button" role="radio" aria-checked={mode === m.key} className={mode === m.key ? 'on' : ''} onClick={() => onChange(m.key)}>{m.label}</button>)}</div><small>{cur.desc}</small></div>
}
function AssignmentSummary({ state, onReload }) {
  if (!state) return null
  if (state.loading) return <div className="assign-summary">전체 배정을 계산하는 중...</div>
  if (state.error) return <div className="assign-summary error"><Info size={16}/><div><b>기말 배정 계산을 불러오지 못했어요.</b><span>Supabase SQL Editor에서 supabase/migrations/20261129_final_assignment.sql 을 먼저 실행해 주세요. ({state.error})</span></div></div>
  const { opt, greedy } = state
  const gain = Math.round((opt.total - greedy.total) * 100) / 100
  return <div className="assign-summary"><div className="as-stats"><div><small>배정 건수</small><b>{opt.matched}<span>건</span></b><em>구매 요청 {opt.requestCount}건 · 상품 {opt.productCount}개 중</em></div><div><small>전체 최적 배정 총점 Z</small><b>{opt.total.toFixed(1)}</b><em>헝가리안 알고리즘</em></div><div><small>최고점부터 순차 배정</small><b>{greedy.total.toFixed(1)}</b><em>{greedy.matched}건 · 최적보다 {gain.toFixed(1)}점 낮음</em></div></div><p>제약: 상품 1개는 최대 요청 1건에(C1), 구매 요청 1건은 최대 상품 1개를(C2) — 같은 구매자의 다른 요청은 각각 배정될 수 있어요, 같은 상품·다른 계정·판매 중·예산·거래시간이 맞는 쌍만(C3). 점수는 구매자 우선순위 가중치로 계산한 M<sub>ij</sub>예요. <button className="text-button" onClick={onReload}>다시 계산</button></p></div>
}

const makeDate = (days = 1, hours = 0) => {
  const date = new Date(Date.now() + days * 86400000 + hours * 3600000)
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
}
const iso = s => new Date(s).toISOString()
const shortDate = s => new Intl.DateTimeFormat('ko-KR', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(s))
const initials = email => (email || '이웃').split('@')[0].slice(0, 10)

function Logo({ compact = false }) {
  return <div className="brand" aria-label="하나더 로고"><div className="brand-mark"><span>1</span><span className="brand-plus">+</span><span>1</span></div>{!compact && <div className="brand-name">하나더<span>.</span></div>}</div>
}

// 앱 설치 버튼: 안드로이드·PC 크롬은 설치 창을 띄우고, 아이폰 사파리는 '홈 화면에 추가' 방법을 안내
function useInstallPrompt() {
  const [deferred, setDeferred] = useState(null)
  const [installed, setInstalled] = useState(false)
  const standalone = typeof window !== 'undefined' && (window.matchMedia?.('(display-mode: standalone)').matches || window.navigator.standalone === true)
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : ''
  const ios = /iphone|ipad|ipod/i.test(ua) && /safari/i.test(ua) && !/crios|fxios|edgios/i.test(ua)
  useEffect(() => {
    const onPrompt = e => { e.preventDefault(); setDeferred(e) }
    const onInstalled = () => { setInstalled(true); setDeferred(null) }
    window.addEventListener('beforeinstallprompt', onPrompt)
    window.addEventListener('appinstalled', onInstalled)
    return () => { window.removeEventListener('beforeinstallprompt', onPrompt); window.removeEventListener('appinstalled', onInstalled) }
  }, [])
  const prompt = async () => {
    if (!deferred) return
    deferred.prompt()
    try { const { outcome } = await deferred.userChoice; if (outcome === 'accepted') setInstalled(true) } catch {}
    setDeferred(null)
  }
  // 안드로이드 앱(Capacitor) 안에서는 이미 설치된 상태이므로 '앱 설치' 버튼을 숨김
  const nativeApp = /HanadeoApp/.test(ua) || Boolean(typeof window !== 'undefined' && window.Capacitor?.isNativePlatform?.())
  let embedded = false
  try { embedded = window.self !== window.top } catch { embedded = true }
  return { canShow: !nativeApp && !embedded && !standalone && !installed && (Boolean(deferred) || ios), ios: ios && !deferred, prompt }
}

function Pill({ icon: Icon, children, warm = false }) {
  return <span className={`pill ${warm ? 'pill-warm' : ''}`}>{Icon && <Icon size={13}/>} {children}</span>
}

function Empty({ icon: Icon, title, subtitle, action, onAction }) {
  return <div className="empty"><div className="empty-icon"><Icon size={28}/></div><h3>{title}</h3><p>{subtitle}</p>{action && <button className="button primary" onClick={onAction}>{action}<ArrowRight size={16}/></button>}</div>
}

function ProductCard({ product, request, userId, onReserve, onRequest, inProgress, preview = false, onPreview, mode = 'top3', assigned = false }) {
  const cfg = buyerConfig(request)
  const item = findItem(product.product_key)
  const result = !preview && request ? (mode === 'final' ? finalProductResult(product, request, Date.now()) : matchingResult(product, request, userId, Date.now(), cfg)) : null
  const price = result?.price ?? currentPrice(product)
  const own = !preview && product.seller_id === userId
  const sale = saleTimeLeft(product)
  const isAvailable = product.status === 'active' && sale.open
  const photo = product.image_path && imageUrl(product.image_path)
  return <article className={`product-card ${assigned ? 'assigned' : ''}`}>
    <div className={`product-visual ${item.color}`}>
      {photo ? <img src={photo} alt={`${product.title} 사진`}/> : <span className="product-emoji">{item.icon}</span>}
      <span className="image-category">{item.category}</span>{assigned && <span className="assigned-chip"><Check size={13}/>나에게 배정</span>}
      {preview ? <span className="score-chip"><Info size={13}/>체험 예시</span> : result && <span className="score-chip" title="내 우선순위로 계산한 점수"><Sparkles size={13}/>내 기준 {result.score.toFixed(1)}점</span>}
    </div>
    <div className="product-content">
      <div className="product-title-row"><h3>{product.title}</h3><span className="product-price">{KRW(price)}</span></div>
      <p className="product-description">{product.description || '이웃과 함께 1+1 상품을 나눠요.'}</p>
      <div className="product-facts">
        <span><MapPin size={14}/>{product.meetup_label}</span>
        <span><Clock3 size={14}/>{sale.label} · {product.quantity ?? 1}개 · {product.trade_method ?? '직거래'}</span>
        <span className="seller-rating"><Star size={14}/>{product.seller_rating_count ? <>판매자 평점 <b>{Number(product.seller_rating_avg).toFixed(1)}</b> ({product.seller_rating_count})</> : '새 판매자 (평가 없음)'}</span>
      </div>
      {result && <div className="match-mini four">{['P','D','T','R'].map(k=><div key={k}><span>{BUYER_FACTOR_LABELS[k]}</span><b>{Math.round(result.factors[k]*100)}%</b></div>)}</div>}
      <div className="card-bottom"><span className="discount"><TrendingDown size={13}/>최저 {KRW(product.min_price)}</span>
        {preview ? <button className="button tiny outline" onClick={onPreview}>체험 모드에서 보기 <ArrowRight size={14}/></button> : own ? <button className="button tiny muted" disabled>내 상품</button> : !isAvailable ? <button className="button tiny muted" disabled>거래 종료</button> : result ? <button className="button tiny primary" disabled={inProgress || !result.timeOverlap} title={!result.timeOverlap ? '거래 가능 시간이 겹치지 않아 예약할 수 없어요' : ''} onClick={() => onReserve(product)}>{inProgress ? '처리 중' : result.timeOverlap ? '매칭 예약' : '시간 조율 필요'}<ArrowUpRight size={14}/></button> : <button className="button tiny outline" onClick={onRequest}>구매 요청 만들기<ArrowRight size={14}/></button>}
      </div>
    </div>
  </article>
}

function RateSeller({ match, myRating, onRate, busy }) {
  const [pick, setPick] = useState(0)
  if (myRating) return <span className="rated"><Star size={14}/>{myRating}점 평가 완료</span>
  return <div className="rate-seller" aria-label="판매자 평가">
    <span>판매자 평가</span>
    {[1, 2, 3, 4, 5].map(n => <button key={n} type="button" className={n <= pick ? 'on' : ''} onClick={() => setPick(n)} aria-label={`${n}점`}><Star size={18}/></button>)}
    <button type="button" className="button tiny primary" disabled={!pick || busy} onClick={() => onRate(match, pick)}>{busy ? '저장 중' : '평가하기'}</button>
  </div>
}

function TopBuyers({ product, list, onLoad, loading, busyId, onSelect }) {
  if (!list) return <div className="top-buyers"><button className="button tiny primary" onClick={onLoad} disabled={loading}>{loading?'계산 중...':'추천 구매자 TOP 3 보기'}<Sparkles size={14}/></button></div>
  return <div className="top-buyers"><div className="top-buyers-head"><Sparkles size={14}/> 추천 구매자 TOP {MODEL.topN} <small>현재가 {KRW(currentPrice(product))} 기준 · M = 100(0.30P + 0.25D + 0.20T + 0.15R + 0.10U)</small>{onLoad && <button className="text-button" onClick={onLoad}>새로고침</button>}</div>
    {list.length===0 ? <p className="muted-small">조건(희망상품·수량·예산·거래시간)을 만족하는 구매자가 아직 없어요.</p> :
    <ol>{list.map((c,i)=><li key={c.id}><span className="tb-rank">{i+1}</span><div className="tb-info"><b>{c.request.nickname ?? c.request.demo_buyer ?? '구매자'}</b><small>{c.request.meetup_label} · {c.km.toFixed(2)}km · 예산 {KRW(c.request.max_budget)} · 긴급도 {c.request.urgency} · 신뢰도 {reliability(c.request.completed_count,c.request.closed_count).toFixed(2)}</small><div className="tb-factors">{FACTORS.map(k=><span key={k}>{k} {c.factors[k].toFixed(2)}</span>)}</div></div><b className="tb-score">{c.score.toFixed(1)}</b><button className="button tiny primary" disabled={busyId===`sel-${c.id}`} onClick={()=>onSelect(c)}>선택</button></li>)}</ol>}
  </div>
}

function AssignedBuyer({ product, pair, busyId, onSelect }) {
  if (!pair) return <div className="top-buyers"><p className="muted-small">이번 전체 배정에서 이 상품에 배정된 구매자가 없어요. (조건이 맞는 구매자가 없거나, 다른 상품에 배정되는 편이 전체 점수가 더 높아요.)</p></div>
  return <div className="top-buyers"><div className="top-buyers-head"><Sparkles size={14}/> 이 상품의 배정 구매자 <small>현재가 {KRW(pair.price ?? currentPrice(product))} 기준 · 기본 가중치 M = 100(0.30P + 0.25D + 0.20T + 0.15R + 0.10U)</small></div>
    <ol><li><span className="tb-rank">✓</span><div className="tb-info"><b>{pair.buyer_nickname ?? '구매자'}</b><small>{pair.km != null ? `${pair.km.toFixed(2)}km · ` : ''}전체 최적 배정 결과 · 구매자 기준 점수 {pair.score.toFixed(1)}</small>{pair.factors && <div className="tb-factors">{['P','D','T','R','U'].map(k=><span key={k}>{k} {pair.factors[k].toFixed(2)}</span>)}</div>}</div><b className="tb-score">{pair.score_default.toFixed(1)}</b><button className="button tiny primary" disabled={busyId===`sel-${pair.request_id}`} onClick={()=>onSelect({ id: pair.request_id, request: { id: pair.request_id, nickname: pair.buyer_nickname } })}>선택</button></li></ol>
  </div>
}

function AuthPanel({ onToast }) {
  const [isSignup, setIsSignup] = useState(false)
  const [nickname, setNickname] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [confirmHint, setConfirmHint] = useState(false)
  const [formError, setFormError] = useState(null)
  const bad = field => formError?.fields.includes(field)
  const edit = setter => e => { setter(e.target.value); if (formError) setFormError(null) }

  const submit = async e => {
    e.preventDefault()
    setBusy(true)
    setConfirmHint(false)
    setFormError(null)
    try {
      if (isSignup) {
        const { data, error } = await supabase.auth.signUp({
          email, password, options: { data: { nickname: nickname.trim() || '이웃' } }
        })
        if (error) throw error
        // 이메일 인증을 켜 둔 경우, 이미 가입된 이메일이면 Supabase가 오류 대신 빈 identities 를 돌려줌
        if (data.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) throw { code: 'user_already_exists' }
        if (!data.session) setConfirmHint(true)
        else onToast('회원가입과 로그인이 완료됐어요.')
      } else {
        const { error } = await supabase.auth.signInWithPassword({ email, password })
        if (error) throw error
        onToast('로그인했어요!')
      }
    } catch (err) { setFormError(authErrorMessage(err)) }
    finally { setBusy(false) }
  }

  return <section className="auth-layout"><div className="auth-story"><Pill icon={HeartHandshake}>우리 동네의 새로운 나눔</Pill><h1>하나는 내가,<br/><em>하나는 우리.</em></h1><p>남는 1+1 상품을 필요한 이웃과 연결해요. 가까운 거리, 합리적인 가격, 가능한 시간까지 똑똑하게 매칭합니다.</p><div className="auth-steps"><div><span>01</span>희망 상품 선택</div><div><span>02</span>매칭 점수 계산</div><div><span>03</span>이웃과 안전하게 거래</div></div></div><form className="auth-panel" onSubmit={submit}><div className="form-eyebrow">WELCOME TO HANADUH</div><h2>{isSignup ? '새로운 나눔 시작하기' : '다시 만나서 반가워요'}</h2><p>Supabase Auth로 안전하게 계정을 관리해요.</p>{isSignup && <label className="field-label">닉네임<input value={nickname} onChange={edit(setNickname)} maxLength={32} placeholder="예: 나눔하는이웃"/></label>}<label className="field-label">이메일<input type="email" autoComplete="email" value={email} onChange={edit(setEmail)} aria-invalid={bad('email')||undefined} className={bad('email')?'invalid':''} placeholder="name@example.com" required/></label><label className="field-label">비밀번호<input type="password" autoComplete={isSignup?'new-password':'current-password'} minLength={6} value={password} onChange={edit(setPassword)} aria-invalid={bad('password')||undefined} className={bad('password')?'invalid':''} placeholder="6자 이상" required/></label>{formError && <div className="auth-error" role="alert"><Info size={17}/><div><b>{formError.text}</b>{formError.detail && <span>{formError.detail}</span>}</div></div>}{confirmHint && <p className="hint success"><CheckCircle2 size={16}/>이메일 인증 링크를 확인해 주세요. 인증 후 로그인할 수 있어요.</p>}<button className="button primary wide" disabled={busy} type="submit">{busy?'처리 중...':isSignup?'회원가입':'로그인'}<ArrowRight size={17}/></button><div className="switch-auth">{isSignup?'이미 계정이 있나요?':'아직 계정이 없나요?'} <button type="button" onClick={()=>{setIsSignup(v=>!v);setFormError(null)}}>{isSignup?'로그인':'회원가입'}</button></div></form></section>
}

function SellForm({ onSubmit, busy }) {
  const [key, setKey] = useState(CATALOG[0].key)
  const [price, setPrice] = useState(String(CATALOG[0].price))
  const [min, setMin] = useState(String(Math.round(CATALOG[0].price*0.45/100)*100))
  const [description, setDescription] = useState('1+1 행사로 구매했어요. 미개봉 새 상품입니다!')
  const [expiry, setExpiry] = useState(makeDate(3))
  const [from, setFrom] = useState(makeDate(0, 1))
  const [until, setUntil] = useState(makeDate(1))
  const [spot, setSpot] = useState(MEETUP_SPOTS[0].key)
  const [image, setImage] = useState(null)
  const [quantity, setQuantity] = useState('1')
  const [method, setMethod] = useState(TRADE_METHODS[0])
  const [condition, setCondition] = useState(CONDITIONS[0])

  const submit = e => {
    e.preventDefault()
    if (new Date(expiry) <= new Date()) return onSubmit(null, '판매 종료 시각은 현재 이후여야 해요.')
    if (new Date(from) >= new Date(until)) return onSubmit(null, '거래 종료 시간이 시작 시간보다 늦어야 해요.')
    if (Number(min) > Number(price) || Number(price) <= 0 || Number(min) < 0) return onSubmit(null, '가격과 최저가를 다시 확인해 주세요.')
    onSubmit({ product_key:key, title:findItem(key).name, description, original_price:Number(price), min_price:Number(min), quantity:Number(quantity), trade_method:method, condition, expires_at:iso(expiry), available_from:iso(from), available_until:iso(until), meetup_label:findSpot(spot).label, latitude:findSpot(spot).lat, longitude:findSpot(spot).lng, image })
  }
  return <div className="form-layout"><div><Pill icon={Package}>SELLER SPACE</Pill><h2 className="section-title">남는 하나를<br/><span>이웃에게 나눠주세요.</span></h2><p className="section-subtitle">1+1 구매 후 남은 미개봉 상품을 등록하면, 조건이 맞는 구매자에게 추천됩니다.</p><div className="tip-card"><Sparkles size={20}/><div><b>시간 기반 동적 가격</b><p>현재가격 = 최저가격 + (최초가격 − 최저가격) × (1 − 경과시간/전체 판매시간). 판매 종료 시각에 최저가격이 되고, 매칭되는 순간의 가격이 확정돼요. 등록 후 <b>내 거래</b>에서 추천 구매자 TOP 3를 볼 수 있어요.</p></div></div></div><form className="entry-card" onSubmit={submit}><div className="form-head"><span className="form-count">01 — 상품 정보</span><h3>판매 상품 등록</h3></div><div className="form-grid"><label className="field-label full">상품 종류<select value={key} onChange={e=>{const selected=findItem(e.target.value);setKey(selected.key);setPrice(String(selected.price));setMin(String(Math.round(selected.price*0.45/100)*100))}}>{CATALOG.map(c=><option key={c.key} value={c.key}>{c.icon} [{c.category}] {c.name}</option>)}</select></label><label className="field-label">최초 판매가격 (원)<input type="number" value={price} onChange={e=>setPrice(e.target.value)} min="1" max="9999999" required/></label><label className="field-label">최저 판매가격 (원)<input type="number" value={min} onChange={e=>setMin(e.target.value)} min="0" max="9999999" required/></label><label className="field-label">수량<input type="number" value={quantity} onChange={e=>setQuantity(e.target.value)} min="1" max="99" required/></label><label className="field-label">상품 상태<select value={condition} onChange={e=>setCondition(e.target.value)}>{CONDITIONS.map(c=><option key={c}>{c}</option>)}</select></label><label className="field-label full">상품 설명<textarea rows="3" maxLength={500} value={description} onChange={e=>setDescription(e.target.value)}/></label></div><div className="form-head border-top"><span className="form-count">02 — 거래 조건</span></div><div className="form-grid"><label className="field-label full">판매 종료 시각 (판매 가능기간 끝 · 소비기한 이전으로)<input type="datetime-local" value={expiry} onChange={e=>setExpiry(e.target.value)} required/></label><label className="field-label">거래 가능 시작<input type="datetime-local" value={from} onChange={e=>setFrom(e.target.value)} required/></label><label className="field-label">거래 가능 종료<input type="datetime-local" value={until} onChange={e=>setUntil(e.target.value)} required/></label><label className="field-label">상품 전달 장소<select value={spot} onChange={e=>setSpot(e.target.value)}>{MEETUP_SPOTS.map(s=><option key={s.key} value={s.key}>{s.label}</option>)}</select></label><label className="field-label">거래 방식<select value={method} onChange={e=>setMethod(e.target.value)}>{TRADE_METHODS.map(m=><option key={m}>{m}</option>)}</select></label><label className="field-label full">상품 사진 (선택 · 5MB 이하)<input type="file" accept="image/jpeg,image/png,image/webp" onChange={e=>setImage(e.target.files?.[0]??null)}/></label></div><button className="button primary wide" type="submit" disabled={busy}>{busy?'등록 중...':'상품 등록하기'}<ArrowRight size={17}/></button></form></div>
}

function RequestForm({ onSubmit, busy }) {
  const [key, setKey] = useState(CATALOG[0].key)
  const [budget, setBudget] = useState('2000')
  const [urgency, setUrgency] = useState(3)
  const [from, setFrom] = useState(makeDate(0,1))
  const [until, setUntil] = useState(makeDate(1))
  const [spot, setSpot] = useState(MEETUP_SPOTS[0].key)
  const [quantity, setQuantity] = useState('1')
  const [priority, setPriority] = useState(DEFAULT_PRIORITY)

  const submit = e => {
    e.preventDefault()
    if (new Date(from) >= new Date(until)) return onSubmit(null,'거래 종료 시간이 시작 시간보다 늦어야 해요.')
    if (new Date(until) <= new Date()) return onSubmit(null,'이미 지난 거래 시간은 선택할 수 없어요.')
    onSubmit({ product_key:key, max_budget:Number(budget), urgency:Number(urgency), quantity:Number(quantity), priority, available_from:iso(from), available_until:iso(until), meetup_label:findSpot(spot).label, latitude:findSpot(spot).lat, longitude:findSpot(spot).lng })
  }
  return <div className="form-layout"><div><Pill icon={ShoppingBag}>BUYER SPACE</Pill><h2 className="section-title">필요한 하나를<br/><span>가장 잘 맞는 이웃에게.</span></h2><p className="section-subtitle">희망상품과 조건을 입력하면 판매자에게 매칭점수 상위 구매자로 추천되고, 나도 조건에 맞는 상품을 점수순으로 볼 수 있어요.</p><div className="factor-card"><p className="factor-heading">우리의 매칭 공식</p><div className="factor-grid five">{FACTORS.map(k=><div key={k}><span>{Math.round(MODEL.weights[k]*100)}%</span><small>{FACTOR_LABELS[k]}</small></div>)}</div><p className="muted-small">희망상품·수량·예산·거래시간을 먼저 통과한 경우에만 점수를 매겨요. 신뢰도는 과거 거래 완료·취소 이력으로 계산되며 처음엔 0.5예요.</p></div></div><form className="entry-card" onSubmit={submit}><div className="form-head"><span className="form-count">01 — 희망 조건</span><h3>구매 요청 등록</h3></div><div className="form-grid"><label className="field-label full">희망 상품<select value={key} onChange={e=>setKey(e.target.value)}>{CATALOG.map(c=><option key={c.key} value={c.key}>{c.icon} {c.name}</option>)}</select></label><label className="field-label">최대 지불 가능가격 (원)<input type="number" value={budget} onChange={e=>setBudget(e.target.value)} min="1" max="9999999" required/></label><label className="field-label">구매 희망수량<input type="number" value={quantity} onChange={e=>setQuantity(e.target.value)} min="1" max="99" required/></label><div className="field-label full"><span>구매 긴급도</span><div className="urgency-row">{[1,2,3,4,5].map(n=><button className={`urgency-option ${urgency===n?'selected':''}`} type="button" key={n} onClick={()=>setUrgency(n)}>{n}</button>)}</div><div className="urgency-caption"><span>여유로워요</span><span>지금 필요해요</span></div></div></div><div className="form-head border-top"><span className="form-count">02 — 거래 조건</span></div><div className="form-grid"><label className="field-label">거래 가능 시작<input type="datetime-local" value={from} onChange={e=>setFrom(e.target.value)} required/></label><label className="field-label">거래 가능 종료<input type="datetime-local" value={until} onChange={e=>setUntil(e.target.value)} required/></label><label className="field-label full">구매자 위치 또는 출발 장소<select value={spot} onChange={e=>setSpot(e.target.value)}>{BUYER_ORIGINS.map(s=><option key={s.key} value={s.key}>{s.label}</option>)}</select></label></div><div className="form-head border-top"><span className="form-count">03 — 내 우선순위</span><p className="muted-small">무엇을 더 중요하게 볼지 순서를 정하면, 보고서 가중치 30·25·20·15·10%가 그 순서대로 배정돼 <b>내가 보는 상품 추천 순서</b>가 바뀌어요. 판매자에게 보이는 매칭점수는 공정성을 위해 기본 가중치로 계산돼요. 내 화면의 R은 <b>판매자 평점</b>이에요.</p></div><PriorityPicker value={priority} onChange={setPriority}/><div className="inline-note"><ShieldCheck size={15}/>실제 거주지가 아닌 공개된 만남 장소를 선택해 주세요.</div><button className="button primary wide" type="submit" disabled={busy}>{busy?'매칭 중...':'상품 매칭하기'}<Sparkles size={17}/></button></form></div>
}

export default function App() {
  const [page, setPage] = useState(() => { try { const p = new URLSearchParams(window.location.search).get('page'); return ['discover','sell','request','matches'].includes(p) ? p : 'discover' } catch { return 'discover' } })
  const [session, setSession] = useState(null)
  const [authLoading, setAuthLoading] = useState(HAS_SUPABASE)
  const [liveProducts, setLiveProducts] = useState([])
  const [liveRequests, setLiveRequests] = useState([])
  const [liveMatches, setLiveMatches] = useState([])
  const [nicknames, setNicknames] = useState({})
  const [confirmId, setConfirmId] = useState(null)
  const [myStats, setMyStats] = useState({completed_count:0,closed_count:0})
  const [liveTop, setLiveTop] = useState({})
  const [sellerRatings, setSellerRatings] = useState({})
  const [myReviews, setMyReviews] = useState({})
  const [activeRequestId, setActiveRequestId] = useState(null)
  const [loading, setLoading] = useState(false)
  const [busyId, setBusyId] = useState(null)
  const [toast, setToast] = useState(null)
  const [search, setSearch] = useState('')
  const [category, setCategory] = useState('all')
  const [menu, setMenu] = useState(false)
  const install = useInstallPrompt()
  const [iosHelp, setIosHelp] = useState(false)
  const [mode, setModeState] = useState(() => { try { return localStorage.getItem('hanadeo-mode') === 'final' ? 'final' : 'top3' } catch { return 'top3' } })
  const setMode = m => { setModeState(m); try { localStorage.setItem('hanadeo-mode', m) } catch { /* 저장 불가 환경 */ } }
  const [assignState, setAssignState] = useState(null)
  const [msgMeta, setMsgMeta] = useState([])
  const [chatId, setChatId] = useState(null)
  const [rateFor, setRateFor] = useState(null)
  const [readMap, setRead] = useStoredMap('hanadeo-chat-read')
  const [seenMap, setSeen] = useStoredMap('hanadeo-notice-seen')
  // 화면을 바꾸면 앱처럼 맨 위에서 시작
  useEffect(() => { try { window.scrollTo({ top: 0 }) } catch {} }, [page])
  const user = session?.user
  // 판매자 평점을 상품에 붙여서 구매자 화면 R 로 사용
  const products = useMemo(() => liveProducts.map(p => ({ ...p, seller_rating_avg: sellerRatings[p.seller_id]?.avg ?? 0, seller_rating_count: sellerRatings[p.seller_id]?.count ?? 0 })), [liveProducts, sellerRatings])
  const requests = liveRequests
  const matches = liveMatches
  const openRequests = requests.filter(r => (r.status ?? 'open') === 'open')
  const pickedRequest = activeRequestId === '__none__' ? null : (openRequests.find(r => r.id === activeRequestId) ?? openRequests[0] ?? null)
  const activeRequest = useMemo(() => pickedRequest && { ...pickedRequest, buyer_id: pickedRequest.buyer_id ?? user?.id, completed_count: myStats.completed_count, closed_count: myStats.closed_count }, [pickedRequest, myStats, user?.id])
  const myProducts = user ? products.filter(p => p.seller_id === user.id) : []

  const notify = useCallback((message, error = false) => setToast({ message, error, id:Date.now() }), [])
  useEffect(() => { if (!toast) return; const timer = setTimeout(() => setToast(null), 4400); return () => clearTimeout(timer) }, [toast])

  useEffect(() => {
    if (!supabase) return
    supabase.auth.getSession().then(({ data, error }) => {
      if (error) notify(error.message, true)
      setSession(data?.session ?? null)
      setAuthLoading(false)
    }).catch(err => {notify(err.message,true);setAuthLoading(false)})
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, current) => setSession(current))
    return () => subscription.unsubscribe()
  }, [notify])

  const refresh = useCallback(async () => {
    if (!session?.user) return
    setLoading(true)
    try {
      // Supabase API 는 한 번에 최대 1,000행만 돌려주므로 1,000개씩 나눠서 끝까지 받기.
      // 받을 상품: 지금 거래 가능한 상품(판매 중 · 판매/거래 시간 남음) + 내 판매글(상태 무관)
      const nowIso = new Date().toISOString()
      const allPages = async build => {
        const out = []
        for (let from = 0; from < 50000; from += 1000) {
          const { data, error } = await build().order('created_at',{ascending:false}).order('id').range(from, from + 999)
          if (error) return { data: null, error }
          out.push(...(data ?? []))
          if (!data || data.length < 1000) break
        }
        return { data: out, error: null }
      }
      const loadProducts = async () => {
        const [open, mine] = await Promise.all([
          allPages(() => supabase.from('products').select('*').eq('status','active').gt('expires_at',nowIso).gt('available_until',nowIso)),
          allPages(() => supabase.from('products').select('*').eq('seller_id',session.user.id))
        ])
        if (open.error || mine.error) return { data: null, error: open.error || mine.error }
        const byId = new Map([...open.data, ...mine.data].map(x => [x.id, x]))
        return { data: [...byId.values()].sort((x, y) => y.created_at.localeCompare(x.created_at)), error: null }
      }
      const [p, r, m] = await Promise.all([
        loadProducts(),
        supabase.from('buyer_requests').select('*').order('created_at',{ascending:false}),
        supabase.from('matches').select('*, products(title,product_key,image_path,meetup_label), buyer_requests(product_key,urgency,meetup_label)').order('created_at',{ascending:false})
      ])
      if (p.error) throw p.error
      if (r.error) throw r.error
      if (m.error) throw m.error
      setLiveProducts(p.data ?? [])
      setLiveRequests(r.data ?? [])
      setLiveMatches(m.data ?? [])
      const ms=await supabase.from('messages').select('id,match_id,sender_id,created_at').order('created_at',{ascending:false}).limit(500)
      if (!ms.error) setMsgMeta(ms.data ?? [])
      const sellerIds=[...new Set((p.data ?? []).map(x=>x.seller_id))]
      if (sellerIds.length) {
        const rt=await supabase.rpc('get_seller_ratings',{p_sellers:sellerIds})
        if (!rt.error) setSellerRatings(Object.fromEntries((rt.data??[]).map(x=>[x.seller_id,{avg:Number(x.rating_avg),count:x.rating_count}])))
      }
      const rv=await supabase.from('seller_reviews').select('match_id,rating')
      if (!rv.error) setMyReviews(Object.fromEntries((rv.data??[]).map(x=>[x.match_id,x.rating])))
      const st=await supabase.rpc('get_trade_stats',{p_user:session.user.id})
      if (!st.error && st.data?.[0]) setMyStats(st.data[0])
      const partnerIds=[...new Set((m.data ?? []).flatMap(x=>[x.buyer_id,x.seller_id]))]
      if (partnerIds.length) {
        const prof=await supabase.from('profiles').select('id,nickname').in('id',partnerIds)
        if (!prof.error) setNicknames(Object.fromEntries((prof.data??[]).map(x=>[x.id,x.nickname])))
      }
    } catch (err) { notify(`데이터를 읽지 못했어요: ${err.message}. README의 SQL 설정을 확인해 주세요.`,true) }
    finally { setLoading(false) }
  }, [session?.user?.id, notify])
  useEffect(() => { refresh() }, [refresh])

  // 거래 상태·채팅만 가볍게 다시 읽기 (판매자 수락·새 메시지 알림용)
  const syncTrades = useCallback(async () => {
    if (!session?.user) return
    const [m, ms] = await Promise.all([
      supabase.from('matches').select('*, products(title,product_key,image_path,meetup_label), buyer_requests(product_key,urgency,meetup_label)').order('created_at',{ascending:false}),
      supabase.from('messages').select('id,match_id,sender_id,created_at').order('created_at',{ascending:false}).limit(500)
    ])
    if (!m.error) setLiveMatches(m.data ?? [])
    if (!ms.error) setMsgMeta(ms.data ?? [])
  }, [session?.user?.id])
  useEffect(() => {
    if (!session?.user) return
    // 실시간 구독 + 실시간이 꺼져 있어도 15초마다·앱으로 돌아올 때 확인
    const ch = supabase.channel?.(`trades-${session.user.id}`)
    ch?.on('postgres_changes', { event: '*', schema: 'public', table: 'matches' }, () => syncTrades())
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages' }, () => syncTrades())
      .subscribe()
    const timer = setInterval(() => { if (document.visibilityState === 'visible') syncTrades() }, 15000)
    const onFocus = () => syncTrades()
    window.addEventListener('focus', onFocus)
    return () => { clearInterval(timer); window.removeEventListener('focus', onFocus); if (ch) supabase.removeChannel?.(ch) }
  }, [session?.user?.id, syncTrades])

  // 기말 모형: 거래 가능한 모든 쌍의 점수표를 받아 전체 최적 배정을 계산
  const loadAssignment = useCallback(async () => {
    if (!session?.user?.id) return
    setAssignState(s => ({ ...(s ?? {}), loading: true, error: null }))
    // 쌍이 1,000개를 넘으면 API 가 잘라서 주므로 1,000개씩 끝까지 받기
    let data = [], error = null
    for (let from = 0; from < 200000; from += 1000) {
      const res = await supabase.rpc('assignment_pairs').range(from, from + 999)
      if (res.error) { error = res.error; break }
      data.push(...(res.data ?? []))
      if (!res.data || res.data.length < 1000) break
    }
    if (error) return setAssignState({ loading: false, error: error.message })
    const pairs = (data ?? []).map(r => ({ ...r, score: Number(r.score_personal), score_default: Number(r.score_default),
      factors: r.f_p == null ? null : { P: +r.f_p, D: +r.f_d, T: +r.f_t, R: +r.f_r, U: +r.f_u }, km: r.distance_km == null ? null : +r.distance_km }))
    setAssignState({ loading: false, error: null, pairs, opt: solveAssignment(pairs), greedy: solveGreedy(pairs) })
  }, [session?.user?.id])
  useEffect(() => { if (mode === 'final') loadAssignment() }, [mode, loadAssignment, liveProducts, liveRequests, liveMatches])
  const myAssigned = mode === 'final' && user && activeRequest ? assignState?.opt?.byRequest.get(activeRequest.id) : null

  // 판매 종료됐거나 거래 가능 시간이 끝난('거래 종료') 상품은 추천·배정·목록 어디에도 넣지 않음
  const activeProducts = useMemo(() => products.filter(p=>p.status==='active'&&saleTimeLeft(p).open),[products])
  const recommended = useMemo(()=>!activeRequest ? [] : mode==='final' ? finalRankProducts(activeProducts, activeRequest, user?.id, Date.now()) : rankProducts(activeProducts, activeRequest, user?.id, Date.now(), buyerConfig(activeRequest)),[activeProducts,activeRequest,user?.id,mode])
  const rankedMap = useMemo(()=>new Map(recommended.map(p=>[p.id,p])),[recommended])
  const passesSearch = useCallback(p => {
    const item=findItem(p.product_key)
    return (category==='all'||item.category===category) && `${p.title} ${p.description||''}`.toLowerCase().includes(search.toLowerCase())
  }, [category, search])
  const shownProducts = useMemo(() => (activeRequest ? recommended : activeProducts).filter(passesSearch), [activeRequest,recommended,activeProducts,passesSearch])
  // 구매 요청이 있을 때 추천 아래에 보여줄 '지금 나눔 중인 상품' (위 추천에 나온 상품은 빼고)
  const otherProducts = useMemo(() => activeRequest ? activeProducts.filter(p => !rankedMap.has(p.id)).filter(passesSearch) : [], [activeRequest,activeProducts,rankedMap,passesSearch])
  const categories = [...new Set(CATALOG.map(x => x.category))]
  const handleSale = async (form, error) => {
    if (error) return notify(error,true)
    setBusyId('sale')
    try {
      const {image,...payload}=form
      {
        let image_path=null
        if (image) {
          if (image.size>5*1024*1024 || !['image/jpeg','image/png','image/webp'].includes(image.type)) throw new Error('JPG, PNG, WEBP 사진만 5MB 이하로 업로드할 수 있어요.')
          const extension=({ 'image/jpeg':'jpg','image/png':'png','image/webp':'webp' })[image.type]
          image_path=`${user.id}/${Date.now()}-${Math.random().toString(36).slice(2)}.${extension}`
          const {error:uploadError}=await supabase.storage.from('product-images').upload(image_path,image,{contentType:image.type})
          if (uploadError) throw uploadError
        }
        const {error:insertError}=await supabase.from('products').insert({...payload,image_path})
        if (insertError) throw insertError
        await refresh()
      }
      notify('상품이 등록됐어요!')
      setPage('discover')
    } catch(err) { notify(err.message,true) }
    finally { setBusyId(null) }
  }

  const handleRequest = async (payload, error) => {
    if (error) return notify(error,true)
    setBusyId('request')
    try {
      {
        const {data,error:insertError}=await supabase.from('buyer_requests').insert(payload).select().single()
        if (insertError) throw insertError
        setActiveRequestId(data.id)
        await refresh()
      }
      notify('구매 요청을 저장하고 매칭을 계산했어요!')
      setPage('discover')
    } catch(err) {notify(err.message,true)}
    finally {setBusyId(null)}
  }

  const handleReserve = async (product, requestId) => {
    const rid = requestId ?? activeRequest?.id
    if (!rid) return setPage('request')
    setBusyId(product.id)
    try {
      {
        const {error}=await supabase.rpc('reserve_match',{p_product_id:product.id,p_request_id:rid})
        if(error) throw error
        await refresh()
      }
      notify('판매자에게 예약을 요청했어요. 판매자가 수락하면 바로 알려드릴게요!')
      setPage('matches')
    } catch(err){notify(err.message,true)}
    finally {setBusyId(null)}
  }

  // 판매자: 추천 구매자 TOP 3 (보고서 4.1)

  const loadLiveTop = async product => {
    setBusyId(`top-${product.id}`)
    try {
      const {data,error}=await supabase.rpc('recommend_buyers',{p_product_id:product.id,p_limit:MODEL.topN})
      if(error) throw error
      setLiveTop(old=>({...old,[product.id]:(data??[]).map(r=>({id:r.request_id,score:Number(r.score),price:r.price,km:r.distance_km,overlapMinutes:Number(r.overlap_minutes),factors:{P:+r.f_p,D:+r.f_d,T:+r.f_t,R:+r.f_r,U:+r.f_u},request:{id:r.request_id,nickname:r.nickname,meetup_label:r.meetup_label,max_budget:r.max_budget,urgency:r.urgency,quantity:r.quantity,completed_count:r.completed_count,closed_count:r.closed_count}}))}))
    } catch(err){notify(err.message,true)}
    finally{setBusyId(null)}
  }

  const selectBuyer = async (product, cand) => {
    setBusyId(`sel-${cand.id}`)
    try {
      {
        const {error}=await supabase.rpc('select_buyer',{p_product_id:product.id,p_request_id:cand.request.id})
        if(error) throw error
        setLiveTop(old=>({...old,[product.id]:undefined}))
        await refresh()
      }
      notify(`${cand.request.nickname ?? '구매자'}님과 매칭했어요. 위 거래 내역에서 확인하세요.`)
    } catch(err){notify(err.message,true)}
    finally{setBusyId(null)}
  }

  const changeMatch = async (match,action) => {
    setBusyId(match.id)
    try {
      {
        const {error}=await supabase.rpc('change_match_status',{p_match_id:match.id,p_action:action})
        if(error) throw error
        await refresh()
      }
      const asBuyer=match.buyer_id===user?.id
      if (action==='complete' && asBuyer && !myReviews[match.id]) setRateFor(match.id)
      notify(action==='cancel'?(match.status==='pending'?'예약 요청을 취소했어요.':'예약이 취소됐어요.'):action==='no_show'?'노쇼로 기록했어요. 구매자 신뢰도에 반영돼요.':asBuyer?'구매 완료! 판매자를 평가해 주세요.':'거래 완료로 변경했어요!')
    } catch(err){notify(err.message,true)}
    finally {setBusyId(null)}
  }

  const rateSeller = async (match, rating) => {
    setBusyId(`rate-${match.id}`)
    try {
      const {error}=await supabase.rpc('rate_seller',{p_match_id:match.id,p_rating:rating})
      if(error) throw error
      setMyReviews(old=>({...old,[match.id]:rating}))
      setRateFor(null)
      notify('판매자 평가를 남겼어요. 고마워요!')
      await refresh()
    } catch(err){notify(err.message,true)}
    finally{setBusyId(null)}
  }

  const withdrawProduct = async product => {
    if (confirmId !== product.id) { setConfirmId(product.id); return }
    setConfirmId(null)
    setBusyId(product.id)
    try {
      const {error}=await supabase.rpc('withdraw_product',{p_product_id:product.id}); if(error) throw error; await refresh()
      notify('판매글을 내렸어요.')
    } catch(err){notify(err.message,true)}
    finally{setBusyId(null)}
  }

  const [showPriority, setShowPriority] = useState(false)
  const updatePriority = async (request, priority) => {
    setLiveRequests(old=>old.map(r=>r.id===request.id?{...r,priority}:r))
    const {error}=await supabase.from('buyer_requests').update({priority}).eq('id',request.id)
    if (error) { notify(`우선순위를 저장하지 못했어요: ${error.message}`,true); await refresh() }
  }

  const closeRequest = async request => {
    setBusyId(request.id)
    try {
{ const {error}=await supabase.rpc('close_request',{p_request_id:request.id}); if(error) throw error; await refresh() }
      setActiveRequestId(null)
      notify('구매 요청을 닫았어요.')
    } catch(err){notify(err.message,true)}
    finally{setBusyId(null)}
  }

  const signOut=async()=>{const {error}=await supabase.auth.signOut();if(error)notify(error.message,true);else{setPage('discover');setActiveRequestId(null)}}
  const respondMatch = async (match, accept) => {
    setBusyId(match.id)
    try {
      const {error}=await supabase.rpc('respond_match',{p_match_id:match.id,p_accept:accept})
      if(error) throw error
      await refresh()
      notify(accept?'예약을 수락했어요. 구매자에게 거래 승인 알림이 갔어요.':'요청을 거절했어요. 상품은 다시 판매 중으로 돌아가요.')
    } catch(err){notify(err.message,true)}
    finally{setBusyId(null)}
  }

  const partnerOf = m => m.partner || nicknames[m.buyer_id===user?.id ? m.seller_id : m.buyer_id]
  const titleOf = m => m.products?.title || products.find(p=>p.id===m.product_id)?.title || '나눔 상품'
  const unreadBy = {}
  for (const x of msgMeta) if (x.sender_id !== user?.id && x.created_at > (readMap[x.match_id] || '')) unreadBy[x.match_id] = (unreadBy[x.match_id] || 0) + 1
  const unreadTotal = Object.values(unreadBy).reduce((a, b) => a + b, 0)
  const markRead = useCallback((id, iso) => { if ((readMap[id] || '') < iso) setRead(id, iso) }, [readMap, setRead])
  const recentIso = iso => iso && Date.now() - Date.parse(iso) < 3 * 864e5
  const notices = []
  if (user) {
    for (const m of matches) {
      const asBuyer = m.buyer_id === user.id
      if (asBuyer && m.status === 'reserved' && recentIso(m.accepted_at) && !seenMap[`acc-${m.id}`])
        notices.push({ key: `acc-${m.id}`, tone: 'good', dismissable: true, title: '거래가 승인됐어요!', body: `${partnerOf(m) || '판매자'}님이 ${titleOf(m)} 예약을 수락했어요. 채팅으로 만날 시간을 정해 보세요.`,
          actions: [{ label: '채팅하기', primary: true, icon: <MessageCircle size={14}/>, onClick: () => { setSeen(`acc-${m.id}`, 1); setChatId(m.id) } }] })
      if (asBuyer && m.status === 'cancelled' && m.before_accept && m.cancelled_by === m.seller_id && recentIso(m.created_at) && !seenMap[`rej-${m.id}`])
        notices.push({ key: `rej-${m.id}`, tone: 'warn', dismissable: true, title: '예약 요청이 거절됐어요', body: `${titleOf(m)} 예약은 판매자 사정으로 거절됐어요. 다른 상품을 찾아보세요.`,
          actions: [{ label: '상품 둘러보기', onClick: () => { setSeen(`rej-${m.id}`, 1); setPage('discover') } }] })
    }
    const pendingIn = matches.filter(m => m.seller_id === user.id && m.status === 'pending').length
    if (pendingIn) notices.push({ key: 'pending', tone: 'warn', dismissable: false, title: `새 예약 요청 ${pendingIn}건`, body: '구매자가 예약을 요청했어요. 수락하면 구매자에게 거래 승인 알림이 가요.',
      actions: page === 'matches' ? [] : [{ label: '확인하기', primary: true, onClick: () => setPage('matches') }] })
    if (unreadTotal && page !== 'matches' && !chatId) notices.push({ key: 'unread', tone: 'warn', dismissable: false, title: `읽지 않은 메시지 ${unreadTotal}개`, body: '거래 상대가 메시지를 보냈어요.',
      actions: [{ label: '내 거래', primary: true, icon: <MessageCircle size={14}/>, onClick: () => setPage('matches') }] })
  }
  const tradeBadge = (user ? matches.filter(m => m.seller_id === user.id && m.status === 'pending').length : 0) + unreadTotal
  const chatMatch = chatId ? matches.find(m => m.id === chatId) : null
  const rateMatch = rateFor ? matches.find(m => m.id === rateFor) : null

  const statusText = m => m.status === 'pending' ? (m.buyer_id === user.id ? '수락 대기' : '예약 요청')
    : m.status === 'reserved' ? '예약 확정' : m.status === 'completed' ? '거래 완료'
    : m.no_show ? '노쇼' : m.before_accept ? (m.cancelled_by === m.seller_id ? '거절됨' : '요청 취소') : '취소됨'
  const renderMatch = m => {
    const item = findItem(m.products?.product_key || products.find(p => p.id === m.product_id)?.product_key)
    const asBuyer = m.buyer_id === user.id, busy = busyId === m.id, unread = unreadBy[m.id] || 0
    const chatBtn = <button className="button tiny outline chat-button" onClick={() => setChatId(m.id)}><MessageCircle size={14}/>채팅{unread > 0 && <span className="chat-badge">{unread}</span>}</button>
    return <article className={`match-row ${m.status === 'pending' && !asBuyer ? 'needs-action' : ''}`} key={m.id}>
      <div className={`match-icon ${item.color}`}>{item.icon}</div>
      <div className="match-info">
        <div className="match-title"><h3>{titleOf(m)}</h3><span className={`status status-${m.status}`}>{statusText(m)}</span></div>
        <div className="match-meta">{asBuyer ? '구매자' : '판매자'}{partnerOf(m) ? ` · 상대 ${partnerOf(m)}` : ''} · 매칭 {Number(m.score).toFixed(1)}점 · 예약 {KRW(m.booked_price)} · {shortDate(m.created_at)}</div>
        {m.status === 'pending' && <div className="match-hint">{asBuyer ? '판매자가 수락하면 알림이 와요. 그동안 채팅으로 먼저 인사해 보세요.' : `${partnerOf(m) || '구매자'}님이 이 상품을 예약하고 싶어해요. 수락하면 거래가 확정돼요.`}</div>}
        {m.status === 'reserved' && asBuyer && <div className="match-hint good">판매자가 거래를 승인했어요. 물건을 받은 뒤 '구매 완료'를 눌러 주세요.</div>}
      </div>
      <div className="match-actions">
        {m.status === 'pending' && !asBuyer && <><button className="button tiny primary" disabled={busy} onClick={() => respondMatch(m, true)}>수락 <Check size={14}/></button><button className="button tiny outline" disabled={busy} onClick={() => respondMatch(m, false)}>거절</button></>}
        {m.status === 'pending' && asBuyer && <button className="button tiny outline" disabled={busy} onClick={() => changeMatch(m, 'cancel')}>요청 취소</button>}
        {m.status === 'reserved' && asBuyer && <><button className="button tiny primary" disabled={busy} onClick={() => changeMatch(m, 'complete')}>구매 완료 <Check size={14}/></button><button className="button tiny outline" disabled={busy} onClick={() => changeMatch(m, 'cancel')}>예약 취소</button></>}
        {m.status === 'reserved' && !asBuyer && <><button className="button tiny primary" disabled={busy} onClick={() => changeMatch(m, 'complete')}>거래 완료 <Check size={14}/></button><button className="button tiny outline" disabled={busy} onClick={() => changeMatch(m, 'no_show')} title="구매자가 나타나지 않았을 때">노쇼 신고</button><button className="button tiny outline" disabled={busy} onClick={() => changeMatch(m, 'cancel')}>예약 취소</button></>}
        {asBuyer && m.status === 'completed' && <RateSeller match={m} myRating={myReviews[m.id]} onRate={rateSeller} busy={busyId === `rate-${m.id}`}/>}
        {(m.status !== 'cancelled' || unread > 0 || msgMeta.some(x => x.match_id === m.id)) && chatBtn}
      </div>
    </article>
  }

  const navs=[{key:'discover',label:'상품 둘러보기',short:'홈',icon:Compass},{key:'sell',label:'상품 나누기',short:'나누기',icon:Plus},{key:'request',label:'구매 요청',short:'요청',icon:SlidersHorizontal},{key:'matches',label:'내 거래',short:'내 거래',icon:ShoppingBag}]

  return <div className="app-shell">
    <header className="site-header"><div className="header-inner"><button className="logo-button" onClick={()=>setPage('discover')}><Logo/></button><nav className={`main-nav ${menu?'open':''}`}>{navs.map(n=><button key={n.key} className={page===n.key?'active':''} onClick={()=>{setPage(n.key);setMenu(false)}}><n.icon size={16}/>{n.label}{n.key==='matches' && tradeBadge>0 && <span className="nav-badge">{tradeBadge}</span>}</button>)}</nav><div className="header-actions">{user && <span className="user-avatar" title={user.email}><UserRound size={17}/></span>}{session && <button className="icon-action" title="로그아웃" onClick={signOut}><LogOut size={19}/></button>}{install.canShow && <button className="install-button" onClick={()=>install.ios ? setIosHelp(true) : install.prompt()}><Download size={15}/>앱 설치</button>}<button className="menu-button" title="메뉴" onClick={()=>setMenu(v=>!v)}>{menu?<X size={22}/>:<Menu size={22}/>}</button></div></div></header>
    {!HAS_SUPABASE ? <main className="container"><div className="loading-panel"><b>서버 설정이 필요해요.</b><br/>VITE_SUPABASE_URL과 VITE_SUPABASE_PUBLISHABLE_KEY 환경 변수를 넣은 뒤 다시 배포해 주세요.</div></main> : authLoading ? <main className="container"><div className="loading-panel">로그인 상태 확인 중...</div></main> : !session ? <main className="container"><AuthPanel onToast={notify}/></main> : <main><NoticeBar notices={notices} onDismiss={k=>setSeen(k,1)}/>
      {page==='discover' && <>
        <section className="hero"><div className="container hero-grid"><div className="hero-copy"><Pill icon={Leaf}>함께 나누면 더 커지는 가치</Pill><h1>남는 하나가,<br/><span>누군가에게</span><br/>필요한 하나로.</h1><p>1+1 상품을 필요한 이웃과 연결해요.<br/>거리부터 가격, 거래 시간까지 똑똑하게.</p><div className="hero-buttons"><button className="button primary" onClick={()=>setPage('request')}>맞는 상품 찾기 <ArrowRight size={17}/></button><button className="button subtle" onClick={()=>setPage('sell')}>상품 등록하기 <Plus size={16}/></button></div><div className="hero-stats"><div><b>{activeProducts.length}<span>개</span></b><small>나눔 상품</small></div><div><b>{matches.filter(m=>m.status==='completed').length}<span>건</span></b><small>완료된 거래</small></div><div><b>5<span>가지</span></b><small>매칭 지표</small></div></div></div><div className="hero-art" aria-hidden="true"><div className="orbit orbit-one"/><div className="orbit orbit-two"/><div className="floating-card float-one"><span>🥛</span><div><small>방금 등록됐어요</small><b>우유 1L</b></div><div className="float-check"><Check size={15}/></div></div><div className="giant-heart"><HeartHandshake size={92} strokeWidth={1.4}/><span className="heart-spark one">✦</span><span className="heart-spark two">✳</span></div><div className="floating-card float-two"><div className="float-circle"><Sparkles size={19}/></div><div><small>스마트 매칭</small><b>가까운 이웃 추천!</b></div></div><div className="orbit-caption">SHARE MORE · WASTE LESS</div></div></div></section>
        <section className="container catalog-section"><div className="section-heading"><div><Pill icon={Sparkles}>{activeRequest?'나에게 딱 맞는 추천':'NEARBY SHARING'}</Pill><h2>{activeRequest?'내 조건에 맞는 상품':'지금 나눔 중인 상품'}<span className="heading-count">{shownProducts.length}</span></h2><p>{activeRequest?`${findItem(activeRequest.product_key).name} · 최대 ${KRW(activeRequest.max_budget)} · 내 우선순위 ${(isValidPriority(activeRequest.priority)?activeRequest.priority:DEFAULT_PRIORITY).map(k=>BUYER_FACTOR_LABELS[k]).join(' > ')}`:'가까운 이웃들이 기다리고 있는 1+1 상품을 살펴보세요.'}</p></div><button className="button subtle" onClick={()=>setPage('request')}>{activeRequest?'구매 요청 추가하기':'내 조건으로 찾기'}<ArrowRight size={16}/></button></div>
        <ModeSwitch mode={mode} onChange={setMode}/>
        {mode==='final' && <AssignmentSummary state={assignState} onReload={loadAssignment}/>}
        {mode==='final' && myAssigned && (()=>{const prod=activeProducts.find(p=>p.id===myAssigned.product_id);const req=openRequests.find(r=>r.id===myAssigned.request_id);return prod && req ? <div className="my-assignment"><div><Pill icon={Check}>MY ASSIGNMENT</Pill><h3>나에게 배정된 상품</h3><p>전체 최적 배정에서 <b>{findItem(req.product_key).name}</b> 요청에 이 상품이 배정됐어요. 예약하면 거래가 시작돼요.</p></div><div className="product-grid single"><ProductCard product={prod} request={req} userId={user.id} mode="final" assigned onReserve={p=>handleReserve(p, req.id)} onRequest={()=>setPage('request')} inProgress={busyId===prod.id}/></div></div> : null})()}
        {mode==='final' && assignState?.opt && !myAssigned && openRequests.length>0 && <p className="muted-small assign-none">이번 전체 배정에서는 이 요청에 배정된 상품이 없어요. 아래 조건에 맞는 상품을 직접 예약할 수도 있어요.</p>}
        {openRequests.length>0 && <div className="request-selector"><span><Zap size={15}/> 적용 중인 구매 요청</span><select value={activeRequest?.id||''} onChange={e=>setActiveRequestId(e.target.value)}>{openRequests.map(r=><option value={r.id} key={r.id}>{findItem(r.product_key).name} · {KRW(r.max_budget)} 이하 · {shortDate(r.created_at)}</option>)}</select><button onClick={()=>setActiveRequestId('__none__')} title="추천 보기만 해제 (요청은 유지)" className="text-button">{activeRequest?'추천 해제':''}</button>{activeRequest && <button onClick={()=>setShowPriority(v=>!v)} className="text-button">내 우선순위 {showPriority?'접기':'바꾸기'}</button>}{activeRequest && <button onClick={()=>closeRequest(activeRequest)} disabled={busyId===activeRequest.id} title="더 이상 필요 없으면 요청을 닫아요" className="text-button">요청 닫기</button>}</div>}
        {activeRequest && showPriority && <div className="priority-panel"><div><b>내 우선순위</b><p>순서를 바꾸면 아래 추천 순서와 '내 기준' 점수가 바로 바뀌어요.</p></div><PriorityPicker compact value={pickedRequest.priority} onChange={pr=>updatePriority(pickedRequest,pr)}/></div>}
        <div className="catalog-tools"><div className="search-box"><Search size={18}/><input placeholder="어떤 상품을 찾으세요?" value={search} onChange={e=>setSearch(e.target.value)}/>{search && <button aria-label="검색 초기화" onClick={()=>setSearch('')}><X size={14}/></button>}</div><div className="category-chips">{['all',...categories].map(c=><button key={c} onClick={()=>setCategory(c)} className={category===c?'chosen':''}>{c==='all'?'전체':c}</button>)}</div></div>
        {loading ? <div className="loading-panel">상품을 불러오는 중...</div> : shownProducts.length ? <div className="product-grid">{shownProducts.map(p=><ProductCard key={p.id} product={p} request={activeRequest} userId={user.id} mode={mode} assigned={!!myAssigned && myAssigned.product_id===p.id && myAssigned.request_id===activeRequest?.id} onReserve={pr=>handleReserve(pr)} onRequest={()=>setPage('request')} inProgress={busyId===p.id}/>)}</div> : <Empty icon={Search} title="조건에 맞는 상품이 없어요" subtitle="다른 상품으로 요청하거나 검색 조건을 변경해 보세요." action="새 구매 요청 만들기" onAction={()=>setPage('request')}/>}
        {!loading && activeRequest && <div className="other-products"><div className="section-heading"><div><Pill icon={ShoppingBag}>NOW SHARING</Pill><h2>지금 나눔 중인 상품<span className="heading-count">{otherProducts.length}</span></h2><p>내 구매 요청과 조건이 맞지 않는 상품까지 모두 보여줘요. 위 추천에 나온 상품은 빼고 보여줘요.</p></div></div>{otherProducts.length ? <div className="product-grid">{otherProducts.map(p=><ProductCard key={p.id} product={p} request={null} userId={user.id} onReserve={handleReserve} onRequest={()=>setPage('request')} inProgress={busyId===p.id}/>)}</div> : <p className="muted-small">지금 다른 판매 중인 상품이 없어요.</p>}</div>}
        </section>
        <section className="container how-section"><div><Pill icon={ShieldCheck}>HOW IT WORKS</Pill><h2>나눔은 쉽고, 매칭은 똑똑하게.</h2></div><div className="how-grid"><div><span>01</span><div className="how-icon"><Package size={26}/></div><h3>상품 등록</h3><p>남는 1+1 상품의 가격과 거래 시간을 알려주세요.</p></div><div><span>02</span><div className="how-icon"><Sparkles size={26}/></div><h3>조건 매칭</h3><p>상품 일치 후 거리·가격·시간·유통기한을 계산해요.</p></div><div><span>03</span><div className="how-icon"><HeartHandshake size={26}/></div><h3>거래 예약</h3><p>안전한 공개 장소에서 만나 나눔을 완성해요.</p></div></div></section></>}
      {page==='sell' && <section className="container inner-page"><SellForm onSubmit={handleSale} busy={busyId==='sale'}/></section>}
      {page==='request' && <section className="container inner-page"><RequestForm onSubmit={handleRequest} busy={busyId==='request'}/></section>}
      {page==='matches' && <section className="container matches-section"><div className="section-heading"><div><Pill icon={HeartHandshake}>MY SHARING</Pill><h2>내 거래 내역</h2><p>예약 요청을 수락하고, 거래 상대와 채팅하고, 거래를 완료할 수 있어요.</p></div><button className="button subtle" onClick={()=>setPage('discover')}>상품 둘러보기 <ArrowRight size={15}/></button></div>{matches.length ? <div className="matches-list">{matches.map(renderMatch)}</div>:<Empty icon={HeartHandshake} title="아직 예약된 거래가 없어요" subtitle="먼저 구매 요청을 작성하고 마음에 드는 상품을 예약해 보세요." action="매칭 상품 찾기" onAction={()=>setPage('request')}/>}
        <div className="section-heading my-products-heading"><div><h2>내 판매글<span className="heading-count">{myProducts.length}</span></h2><p>{mode==='final'?'전체 최적 배정에서 각 판매글에 배정된 구매자를 보여줘요. 선택하면 거래가 시작돼요.':'판매 중인 글마다 매칭점수 상위 구매자 TOP 3를 추천해요. 마음에 드는 구매자를 선택하면 거래가 시작돼요.'}</p></div></div>
        <ModeSwitch mode={mode} onChange={setMode}/>
        {mode==='final' && <AssignmentSummary state={assignState} onReload={loadAssignment}/>}
        {myProducts.length ? <div className="matches-list">{myProducts.map(p=>{const item=findItem(p.product_key);const label={active:'판매 중',reserved:'예약 중',sold:'판매 완료',withdrawn:'내림'}[p.status]||p.status;return <article className="match-row" key={p.id}><div className={`match-icon ${item.color}`}>{item.icon}</div><div className="match-info"><div className="match-title"><h3>{p.title}</h3><span className={`status status-${p.status==='active'?'reserved':p.status==='sold'?'completed':'cancelled'}`}>{label}</span></div><div className="match-meta">현재 {KRW(currentPrice(p))} · 최저 {KRW(p.min_price)} · {p.meetup_label} · {hoursLeft(p.expires_at)}</div></div><div className="match-actions">{p.status==='active' && <button className="button tiny outline" disabled={busyId===p.id} onClick={()=>withdrawProduct(p)}>{confirmId===p.id?'정말 내릴까요? 한 번 더 누르기':'판매 내리기'}</button>}</div>{p.status==='active' && mode==='final' && assignState?.opt && <AssignedBuyer product={p} pair={assignState.opt.byProduct.get(p.id)} busyId={busyId} onSelect={c=>selectBuyer(p,c)}/>}{p.status==='active' && mode==='top3' && <TopBuyers product={p} list={liveTop[p.id]} onLoad={()=>loadLiveTop(p)} loading={busyId===`top-${p.id}`} busyId={busyId} onSelect={c=>selectBuyer(p,c)}/>}</article>})}</div> : <p className="muted-small">아직 등록한 판매글이 없어요.</p>}
      </section>}
    </main>}
    <footer className="footer"><div className="container footer-inner"><Logo/><div><p>하나의 나눔, 두 배의 가치.</p><small>대학생 1+1 나눔 매칭 프로젝트 · 시연용 프로토타입</small></div><div className="footer-safe"><ShieldCheck size={18}/> 공개 만남 장소에서 안전하게 거래하세요.</div></div></footer>
    <nav className="tab-bar" aria-label="하단 메뉴">{navs.map(n=><button key={n.key} className={`${page===n.key?'active':''} ${n.key==='sell'?'tab-main':''}`} onClick={()=>setPage(n.key)} aria-current={page===n.key?'page':undefined}><span className="tab-icon"><n.icon size={n.key==='sell'?22:20}/>{n.key==='matches' && tradeBadge>0 && <span className="nav-badge">{tradeBadge}</span>}</span><span className="tab-label">{n.short}</span></button>)}</nav>
    {iosHelp && <div className="sheet-backdrop" onClick={()=>setIosHelp(false)}><div className="install-sheet" onClick={e=>e.stopPropagation()} role="dialog" aria-label="홈 화면에 추가하는 방법"><img src="/icons/icon-192.png" alt="" width="56" height="56"/><h3>하나더를 홈 화면에 추가하기</h3><ol><li>Safari 아래쪽의 <b>공유</b> 버튼 <Share size={15}/>을 눌러요.</li><li><b>홈 화면에 추가</b>를 골라요.</li><li>오른쪽 위 <b>추가</b>를 누르면 앱처럼 열려요.</li></ol><button className="button primary wide" onClick={()=>setIosHelp(false)}>확인</button></div></div>}
    {chatMatch && <ChatPanel match={chatMatch} me={user.id} title={`${titleOf(chatMatch)} · ${KRW(chatMatch.booked_price)}`} partnerName={partnerOf(chatMatch)} canWrite={chatMatch.status!=='cancelled'} onClose={()=>setChatId(null)} onSeen={markRead} notify={notify}/>}
    {rateMatch && <RateModal match={rateMatch} title={titleOf(rateMatch)} sellerName={partnerOf(rateMatch)} busy={busyId===`rate-${rateMatch.id}`} onRate={rateSeller} onClose={()=>setRateFor(null)}/>}
    {toast && <div className={`toast ${toast.error?'toast-error':''}`} role="status">{toast.error?<Info size={18}/>:<CheckCircle2 size={18}/>}<span>{toast.message}</span><button onClick={()=>setToast(null)} aria-label="닫기"><X size={15}/></button></div>}
  </div>
}
