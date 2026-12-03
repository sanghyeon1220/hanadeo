// 거래 수락 알림 · 구매 완료 후 평가 · 거래 채팅
import { useCallback, useEffect, useRef, useState } from 'react'
import { BellRing, Check, MessageCircle, Send, Star, X } from 'lucide-react'
import { supabase } from './lib/supabase'

// ---------- 기기에 저장하는 작은 상태 (읽음 표시 · 알림 닫음) ----------
const load = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key)) ?? fallback } catch { return fallback } }
const save = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)) } catch { /* 저장 불가 환경 */ } }
export function useStoredMap(key) {
  const [map, setMap] = useState(() => load(key, {}))
  const set = useCallback((k, v) => setMap(old => { const next = { ...old, [k]: v }; save(key, next); return next }), [key])
  return [map, set]
}

const timeLabel = iso => {
  const d = new Date(iso), now = new Date()
  const hm = d.toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' })
  return d.toDateString() === now.toDateString() ? hm : `${d.getMonth() + 1}/${d.getDate()} ${hm}`
}

// ---------- 상단 알림 ----------
export function NoticeBar({ notices, onDismiss }) {
  if (!notices.length) return null
  return <div className="notice-stack container" role="status" aria-live="polite">
    {notices.map(n => <div key={n.key} className={`notice notice-${n.tone}`}>
      <span className="notice-icon">{n.tone === 'good' ? <Check size={17}/> : <BellRing size={17}/>}</span>
      <div className="notice-text"><b>{n.title}</b><span>{n.body}</span></div>
      <div className="notice-actions">
        {n.actions.map(a => <button key={a.label} className={`button tiny ${a.primary ? 'primary' : 'outline'}`} onClick={a.onClick}>{a.icon}{a.label}</button>)}
        {n.dismissable && <button className="notice-close" aria-label="알림 닫기" onClick={() => onDismiss(n.key)}><X size={16}/></button>}
      </div>
    </div>)}
  </div>
}

// ---------- 별점 ----------
export function StarPicker({ value, onChange, size = 28 }) {
  return <div className="star-picker" role="radiogroup" aria-label="별점">
    {[1, 2, 3, 4, 5].map(n => <button key={n} type="button" role="radio" aria-checked={value === n} aria-label={`${n}점`} className={n <= value ? 'on' : ''} onClick={() => onChange(n)}><Star size={size}/></button>)}
  </div>
}

const RATING_WORDS = ['', '별로였어요', '아쉬웠어요', '보통이에요', '좋았어요', '최고예요']
export function RateModal({ match, title, sellerName, busy, onRate, onClose }) {
  const [pick, setPick] = useState(0)
  return <div className="modal-backdrop" onClick={onClose}>
    <div className="modal-card rate-modal" role="dialog" aria-modal="true" aria-label="판매자 평가" onClick={e => e.stopPropagation()}>
      <button className="modal-close" aria-label="닫기" onClick={onClose}><X size={18}/></button>
      <span className="rate-check"><Check size={26}/></span>
      <h3>구매를 완료했어요</h3>
      <p><b>{sellerName || '판매자'}</b>님과의 <b>{title}</b> 거래는 어땠나요?<br/>남긴 별점은 판매자 평점(R)에 반영돼요.</p>
      <StarPicker value={pick} onChange={setPick}/>
      <small className="rate-word">{RATING_WORDS[pick] || '별을 눌러 평가해 주세요'}</small>
      <div className="modal-buttons">
        <button className="button outline" onClick={onClose}>나중에 할게요</button>
        <button className="button primary" disabled={!pick || busy} onClick={() => onRate(match, pick)}>{busy ? '저장 중...' : '평가 남기기'}</button>
      </div>
    </div>
  </div>
}

// ---------- 채팅 ----------
export function ChatPanel({ match, me, title, partnerName, canWrite, onClose, onSeen, notify }) {
  const [messages, setMessages] = useState([])
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const listRef = useRef(null)

  const merge = useCallback(rows => setMessages(old => {
    const byId = new Map(old.map(m => [m.id, m]))
    for (const r of rows) byId.set(r.id, r)
    return [...byId.values()].sort((a, b) => a.created_at.localeCompare(b.created_at))
  }), [])

  const fetchAll = useCallback(async () => {
    const { data, error } = await supabase.from('messages').select('*').eq('match_id', match.id).order('created_at', { ascending: true })
    if (error) { notify(`채팅을 불러오지 못했어요: ${error.message}`, true); return }
    merge(data ?? []); setLoaded(true)
  }, [match.id, merge, notify])

  useEffect(() => {
    fetchAll()
    // 실시간으로 새 메시지 받기 + 실시간이 꺼져 있어도 4초마다 확인
    const channel = supabase.channel?.(`chat-${match.id}`)
    channel?.on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages', filter: `match_id=eq.${match.id}` }, payload => merge([payload.new])).subscribe()
    const timer = setInterval(fetchAll, 4000)
    return () => { clearInterval(timer); if (channel) supabase.removeChannel?.(channel) }
  }, [match.id, fetchAll, merge])

  useEffect(() => {
    const el = listRef.current
    if (el) el.scrollTop = el.scrollHeight
    if (messages.length) onSeen(match.id, messages.at(-1).created_at)
  }, [messages, match.id, onSeen])

  const send = async e => {
    e.preventDefault()
    const body = text.trim()
    if (!body || sending) return
    setSending(true)
    const { data, error } = await supabase.from('messages').insert({ match_id: match.id, sender_id: me, body }).select().single()
    setSending(false)
    if (error) return notify(`메시지를 보내지 못했어요: ${error.message}`, true)
    setText(''); merge([data])
  }

  return <div className="modal-backdrop chat-backdrop" onClick={onClose}>
    <section className="chat-panel" role="dialog" aria-modal="true" aria-label={`${partnerName || '상대방'}님과 채팅`} onClick={e => e.stopPropagation()}>
      <header className="chat-head">
        <span className="chat-avatar"><MessageCircle size={18}/></span>
        <div><b>{partnerName || '거래 상대'}</b><small>{title}</small></div>
        <button className="modal-close" aria-label="채팅 닫기" onClick={onClose}><X size={18}/></button>
      </header>
      <div className="chat-list" ref={listRef}>
        {!loaded ? <p className="chat-empty">불러오는 중...</p>
          : messages.length === 0 ? <p className="chat-empty">아직 대화가 없어요.<br/>만날 시간과 장소를 먼저 이야기해 보세요.</p>
          : messages.map((m, i) => {
            const mine = m.sender_id === me
            const showTime = i === messages.length - 1 || messages[i + 1].sender_id !== m.sender_id || messages[i + 1].created_at.slice(0, 16) !== m.created_at.slice(0, 16)
            return <div key={m.id} className={`bubble-row ${mine ? 'mine' : ''}`}>
              <p className="bubble">{m.body}</p>{showTime && <time>{timeLabel(m.created_at)}</time>}
            </div>
          })}
      </div>
      {canWrite
        ? <form className="chat-input" onSubmit={send}>
            <input value={text} maxLength={500} onChange={e => setText(e.target.value)} placeholder="메시지를 입력하세요" aria-label="메시지"/>
            <button className="button primary" disabled={!text.trim() || sending} aria-label="보내기"><Send size={16}/></button>
          </form>
        : <p className="chat-closed">취소된 거래라 대화를 이어갈 수 없어요.</p>}
    </section>
  </div>
}
