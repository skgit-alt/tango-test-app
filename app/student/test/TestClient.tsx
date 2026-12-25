'use client'

import { useEffect, useState, useCallback, useRef } from 'react'
import { useRouter } from 'next/navigation'
import { Test, Session, Question } from '@/lib/supabase/types'

const QUESTIONS_PER_PAGE = 100

interface CheatWarning {
  visible: boolean
  count: number
  eventType: string
  durationSeconds: number | null
}

export default function TestClient({
  test,
  session,
  questions,
  initialAnswers,
  isPractice = false,
}: {
  test: Test
  session: Session
  questions: Question[]
  initialAnswers: Record<string, number | null>
  isPractice?: boolean
}) {
  const router = useRouter()

  const [answers, setAnswers] = useState<Record<string, number | null>>(initialAnswers)
  const [wordOrders, setWordOrders] = useState<Record<string, number[]>>({})
  const [fillInputs, setFillInputs] = useState<Record<string, string[]>>({})
  const [dragInfo, setDragInfo] = useState<{ qId: string; wordIdx: number; fromPos?: number; ghostX: number; ghostY: number } | null>(null)
  const [dropIndicator, setDropIndicator] = useState<{ qId: string; pos: number } | null>(null)
  const dragRef = useRef<{ qId: string; wordIdx: number; fromPos?: number; dropPos: number | null } | null>(null)
  const pointerMovedRef = useRef(false)
  const [currentPage, setCurrentPage] = useState(session.current_page ?? 1)
  const [flagged, setFlagged] = useState<Set<string>>(new Set())
  const [showFlaggedOnly, setShowFlaggedOnly] = useState(false)
  const [timeLeft, setTimeLeft] = useState<number>(() => {
    if (!session.started_at) return test.time_limit
    const elapsed = Math.floor((Date.now() - new Date(session.started_at).getTime()) / 1000)
    return Math.max(0, test.time_limit - elapsed)
  })
  const [submitting, setSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [retryCount, setRetryCount] = useState(0)
  const [showSubmitConfirm, setShowSubmitConfirm] = useState(false)
  const [cheatWarning, setCheatWarning] = useState<CheatWarning>({
    visible: false,
    count: 0,
    eventType: '',
    durationSeconds: null,
  })
  const [contentHidden, setContentHidden] = useState(false)
  const [deviceBlocked, setDeviceBlocked] = useState(false)
  const [splitViewBlocked, setSplitViewBlocked] = useState(false)
  const [splitViewSeconds, setSplitViewSeconds] = useState(0)
  const [cheatLiveSeconds, setCheatLiveSeconds] = useState(0)
  const cheatCountRef = useRef(0)
  const lastLeaveCheatRef = useRef<number>(0)
  const cheatDepartureTimeRef = useRef<number | null>(null)
  const cheatPendingTypeRef = useRef<string>('')
  const splitViewStartRef = useRef<number | null>(null)
  const splitViewTimerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const cheatLiveTimerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const submittingRef = useRef(false)
  const currentSectionLabelRef = useRef<string | null>(null)
  const deviceTokenRef = useRef<string>('')
  const fullScreenWidthRef = useRef<number>(0)
  const keyboardLastVisibleRef = useRef<number>(0)
  const topRef = useRef<HTMLDivElement>(null)
  const answersRef = useRef(answers)
  const submitTestRef = useRef<() => void>(() => {})

  const MAX_RETRIES = 3
  const RETRY_DELAYS = [1000, 2000, 3000]
  const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

  type SectionPage = { label: 'A' | 'B' | 'C' | 'D'; start: number; end: number }
  const sectionPages: SectionPage[] | null =
    test.mode === 55 ? [
      { label: 'A', start: 0, end: 20 },
      { label: 'B', start: 20, end: 40 },
      { label: 'C', start: 40, end: 45 },
      { label: 'D', start: 45, end: 50 },
    ] :
    test.mode === 45 ? [
      { label: 'A', start: 0, end: 20 },
      { label: 'B', start: 20, end: 40 },
      { label: 'C', start: 40, end: 45 },
    ] :
    test.mode === 40 ? [
      { label: 'A', start: 0, end: 20 },
      { label: 'B', start: 20, end: 40 },
    ] :
    null

  const currentSection = sectionPages ? sectionPages[currentPage - 1] : null
  const currentSectionLabel = currentSection?.label ?? null

  const totalPages =
    test.mode === 600 ? 6 :
    test.mode === 300 ? 3 :
    sectionPages ? sectionPages.length :
    1

  const pageQuestions = (test.mode === 300 || test.mode === 600)
    ? questions.slice((currentPage - 1) * QUESTIONS_PER_PAGE, currentPage * QUESTIONS_PER_PAGE)
    : sectionPages && currentSection
    ? questions.slice(currentSection.start, currentSection.end)
    : questions

  // ★絞り込み時は全問題から flagged のものだけを表示
  const displayQuestions = showFlaggedOnly
    ? questions.filter((q) => flagged.has(q.id))
    : pageQuestions

  // answersRefを常に最新の状態に保つ（定期保存用）
  useEffect(() => { answersRef.current = answers }, [answers])

  const submitTest = useCallback(async () => {
    if (submittingRef.current) return
    submittingRef.current = true
    setSubmitting(true)
    setSubmitError(null)
    setRetryCount(0)

    const normalize = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ')
    const answersArray = questions.map((q) => {
      if (q.word_slots) {
        try {
          const ws = JSON.parse(q.word_slots) as { words?: string[]; answer?: string; blanks?: string[]; sentence?: string }
          if (ws.blanks) {
            // Section D: fill-in-the-blank
            const inputs = fillInputs[q.id] ?? []
            const allFilled = inputs.length === ws.blanks.length && inputs.every(inp => inp.trim().length > 0)
            if (!allFilled) return { question_id: q.id, selected_answer: null as null, flagged: flagged.has(q.id), student_answer_text: null as string | null }
            const isCorrect = ws.blanks.every((b, i) => normalize(inputs[i] ?? '') === normalize(b))
            return { question_id: q.id, selected_answer: isCorrect ? 1 : 2, flagged: flagged.has(q.id), student_answer_text: inputs.join(' / ') }
          }
          // Section C: word arrangement
          const words = ws.words ?? []
          const answer = ws.answer ?? ''
          const order = wordOrders[q.id] ?? []
          if (order.length !== words.length) return { question_id: q.id, selected_answer: null as null, flagged: flagged.has(q.id), student_answer_text: null as string | null }
          const arranged = order.map(i => words[i]).join(' ')
          const isCorrect = arranged.toLowerCase() === answer.toLowerCase()
          return { question_id: q.id, selected_answer: isCorrect ? 1 : 2, flagged: flagged.has(q.id), student_answer_text: arranged }
        } catch { return { question_id: q.id, selected_answer: null as null, flagged: flagged.has(q.id), student_answer_text: null as string | null } }
      }
      return { question_id: q.id, selected_answer: answers[q.id] ?? null, flagged: flagged.has(q.id) }
    })

    let lastError = '不明なエラー'

    for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
      if (attempt > 0) {
        setRetryCount(attempt)
        await sleep(RETRY_DELAYS[attempt - 1])
      }
      try {
        const res = await fetch('/api/student/submit-test', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sessionId: session.id, answers: answersArray }),
        })
        if (res.ok) {
          // 成功 → ページ遷移（submittingRefはリセットしない）
          if (isPractice) router.push(`/student/result?sessionId=${session.id}`)
          else router.push('/student/waiting-result')
          return
        }
        lastError = `サーバーエラー (${res.status})`
        console.error(`[submit-test] attempt ${attempt + 1} failed: HTTP ${res.status}`)
      } catch (err) {
        lastError = 'ネットワークエラー'
        console.error(`[submit-test] attempt ${attempt + 1} network error:`, err)
      }
    }

    // 全リトライ失敗
    console.error('[submit-test] all retries failed:', lastError)
    setSubmitting(false)
    setRetryCount(0)
    submittingRef.current = false
    setSubmitError(lastError)
  }, [answers, wordOrders, fillInputs, questions, session.id, router, flagged, isPractice])

  // started_at が null（リセット後の受け直し）のときは開始時刻を今に設定
  useEffect(() => {
    if (!session.started_at && !isPractice) {
      fetch('/api/student/start-test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ testId: test.id }),
      }).catch((e) => console.error('[start-test on retake]', e))
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 端末ロック：このデバイスでセッションを確保し、30秒ごとにハートビート送信
  useEffect(() => {
    const token = crypto.randomUUID()
    deviceTokenRef.current = token

    const claim = async () => {
      try {
        const res = await fetch('/api/student/claim-session', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sessionId: session.id, deviceToken: token }),
        })
        const data = await res.json()
        if (data.blocked) setDeviceBlocked(true)
      } catch (e) {
        console.error('[claim-session] error:', e)
      }
    }
    claim()

    const heartbeat = setInterval(async () => {
      if (submittingRef.current) return
      try {
        await fetch('/api/student/heartbeat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sessionId: session.id, deviceToken: token }),
        })
      } catch (e) {
        console.error('[heartbeat] error:', e)
      }
    }, 60000)

    return () => clearInterval(heartbeat)
  }, [session.id])

  // 60秒ごとに答案をDBへ定期保存（練習テストは除外）
  useEffect(() => {
    if (isPractice) return
    const interval = setInterval(async () => {
      if (submittingRef.current) return
      const answersArray = questions.map((q) => ({
        question_id: q.id,
        selected_answer: answersRef.current[q.id] ?? null,
      }))
      try {
        await fetch('/api/student/save-answers', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sessionId: session.id, answers: answersArray }),
        })
      } catch (e) {
        console.error('[save-answers] periodic save failed:', e)
      }
    }, 60_000)
    return () => clearInterval(interval)
  }, [questions, session.id, isPractice])

  useEffect(() => { submitTestRef.current = submitTest }, [submitTest])
  useEffect(() => { currentSectionLabelRef.current = currentSectionLabel }, [currentSectionLabel])

  useEffect(() => {
    if (timeLeft <= 0) { submitTestRef.current(); return }
    // インターバルのカウントではなく実時刻から残り秒を計算する
    // （連打等でJSスレッドが詰まっても時間が止まらない）
    const startedAt = session.started_at
      ? new Date(session.started_at).getTime()
      : Date.now()
    const endAt = startedAt + test.time_limit * 1000
    const timer = setInterval(() => {
      const remaining = Math.max(0, Math.floor((endAt - Date.now()) / 1000))
      setTimeLeft(remaining)
      if (remaining <= 0) {
        clearInterval(timer)
        submitTestRef.current()
      }
    }, 500)
    return () => clearInterval(timer)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const logCheat = useCallback((eventType: 'tab_leave' | 'app_switch') => {
    if (submittingRef.current) return
    // 重複発火防止（1秒以内は無視）
    const now = Date.now()
    if (now - lastLeaveCheatRef.current < 1000) return
    lastLeaveCheatRef.current = now
    cheatDepartureTimeRef.current = now
    cheatPendingTypeRef.current = eventType
    cheatCountRef.current += 1
    // ライブ秒数カウンター開始
    setCheatLiveSeconds(0)
    if (cheatLiveTimerRef.current) clearInterval(cheatLiveTimerRef.current)
    cheatLiveTimerRef.current = setInterval(() => setCheatLiveSeconds(s => s + 1), 1000)
    setCheatWarning({ visible: true, count: cheatCountRef.current, eventType, durationSeconds: null })
    setContentHidden(true)
    // API呼び出しは復帰時（handleReturn）で行う
  }, [])

  // 復帰時に離脱時間を計算してAPIに記録
  useEffect(() => {
    const handleReturn = () => {
      if (!cheatDepartureTimeRef.current || !cheatPendingTypeRef.current) return
      // ライブカウンター停止
      if (cheatLiveTimerRef.current) { clearInterval(cheatLiveTimerRef.current); cheatLiveTimerRef.current = null }
      // クールダウンリセット（戻ってきたらすぐ次の離脱も検知できるように）
      lastLeaveCheatRef.current = 0
      const duration = Math.round((Date.now() - cheatDepartureTimeRef.current) / 1000)
      const eventType = cheatPendingTypeRef.current
      cheatDepartureTimeRef.current = null
      cheatPendingTypeRef.current = ''
      setCheatWarning(prev => ({ ...prev, durationSeconds: duration }))
      fetch('/api/student/log-cheat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: session.id, eventType, durationSeconds: duration }),
      }).catch(e => console.error('[logCheat return] failed:', e))
    }
    const onVisibleChange = () => { if (document.visibilityState === 'visible') handleReturn() }
    const onFocus = () => { if (!document.hidden) handleReturn() }
    document.addEventListener('visibilitychange', onVisibleChange)
    window.addEventListener('focus', onFocus)
    return () => {
      document.removeEventListener('visibilitychange', onVisibleChange)
      window.removeEventListener('focus', onFocus)
    }
  }, [session.id])

  useEffect(() => {
    const fn = () => { if (document.visibilityState === 'hidden') logCheat('tab_leave') }
    document.addEventListener('visibilitychange', fn)
    return () => document.removeEventListener('visibilitychange', fn)
  }, [logCheat])

  useEffect(() => {
    const fn = () => {
      const vv = window.visualViewport
      // blurの瞬間にキーボードが出ているか確認
      const keyboardCurrentlyVisible = vv ? window.innerHeight - vv.height > 100 : false
      // 最後の入力欄ではiOSがvisualViewportを先にリサイズしてからblurを発火するため、
      // 直近800ms以内にキーボードが表示されていた場合も▼ボタン操作とみなして無視
      const recentKeyboard = Date.now() - keyboardLastVisibleRef.current < 800
      setTimeout(() => {
        if (!document.hidden && !keyboardCurrentlyVisible && !recentKeyboard) logCheat('app_switch')
      }, 100)
    }
    window.addEventListener('blur', fn)
    return () => window.removeEventListener('blur', fn)
  }, [logCheat])

  // キーボード表示タイムスタンプを常時追跡（セクション問わず・blurハンドラーが参照）
  useEffect(() => {
    const vv = window.visualViewport
    if (!vv) return
    const track = () => {
      if (window.innerHeight - vv.height > 100) {
        keyboardLastVisibleRef.current = Date.now()
      }
    }
    vv.addEventListener('resize', track)
    return () => vv.removeEventListener('resize', track)
  }, [])

  // Slide Over等でキーボードが出たことを検知（Dページのみスキップ）
  useEffect(() => {
    const vv = window.visualViewport
    if (!vv) return
    let prevKeyboardShowing = false
    const onResize = () => {
      if (currentSectionLabelRef.current === 'D') return
      const keyboardShowing = window.innerHeight - vv.height > 150
      if (keyboardShowing && !prevKeyboardShowing) logCheat('app_switch')
      prevKeyboardShowing = keyboardShowing
    }
    vv.addEventListener('resize', onResize)
    return () => vv.removeEventListener('resize', onResize)
  }, [logCheat])

  useEffect(() => {
    // テスト開始時の幅を記録（Split View判定の基準）
    fullScreenWidthRef.current = window.innerWidth

    // 向きが変わったらベースライン幅をリセット（縦↔横の変化で誤検知しないよう）
    const resetBaseline = () => {
      setTimeout(() => { fullScreenWidthRef.current = window.innerWidth }, 400)
    }
    window.addEventListener('orientationchange', resetBaseline)
    screen.orientation?.addEventListener('change', resetBaseline)

    const isSplitView = () => {
      // Method 1: screen.widthが全画面幅を返す場合（デスクトップ・iPhone等）
      if (screen.width > 0 && (window.innerWidth / screen.width) < 0.65) return true
      // Method 2: iPadOS（screen.width = window.innerWidthになるため別途判定）
      // iPadOS 13以降はMacintoshとして検出されるため両方チェック
      const isIPad = /iPad/.test(navigator.userAgent) ||
        (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)
      if (!isIPad) return false
      // 起動時の幅から8%以上縮小された場合はSplit View/Stage Managerとみなす
      // iPadOS 16以降のSplit Viewは自由ドラッグ可能なため相対値で判定
      if (fullScreenWidthRef.current > 0 && window.innerWidth < fullScreenWidthRef.current * 0.92) return true
      // フォールバック: 絶対値チェック（iPad mini等の小型モデル）
      const isLandscape = screen.orientation
        ? screen.orientation.type.includes('landscape')
        : window.matchMedia('(orientation: landscape)').matches
      if (window.innerWidth < (isLandscape ? 1000 : 700)) return true
      // Method 3（2026-10-23 追加・iPad で確認済み）: 新しい iPadOS は Safari の窓を少し小さくしても screen が画面全体（例 1024×1366）を返す。
      // 全画面なら幅は画面全体の長い辺（縦向きは短い辺）と同じ。少しでも狭ければ横に別アプリを置ける＝全画面でない（テスト開始前から小さくしていても検知）
      const longSide = Math.max(screen.width, screen.height)
      const shortSide = Math.min(screen.width, screen.height)
      const full = isLandscape ? longSide : shortSide
      return full > 0 && window.innerWidth < full - 4
    }
    const startSplitViewTracking = () => {
      cheatCountRef.current += 1
      splitViewStartRef.current = Date.now()
      setSplitViewSeconds(0)
      if (splitViewTimerRef.current) clearInterval(splitViewTimerRef.current)
      splitViewTimerRef.current = setInterval(() => setSplitViewSeconds(s => s + 1), 1000)
    }

    const endSplitViewTracking = () => {
      if (splitViewTimerRef.current) { clearInterval(splitViewTimerRef.current); splitViewTimerRef.current = null }
      const duration = splitViewStartRef.current ? Math.round((Date.now() - splitViewStartRef.current) / 1000) : null
      splitViewStartRef.current = null
      setSplitViewSeconds(0)
      fetch('/api/student/log-cheat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: session.id, eventType: 'split_view', durationSeconds: duration }),
      }).catch(e => console.error('[logCheat split_view] failed:', e))
    }

    let prevInSplitView = isSplitView()

    // 初期チェック（テスト開始前から画面分割していた場合）
    if (prevInSplitView) {
      setSplitViewBlocked(true)
      startSplitViewTracking()
    }

    const check = () => {
      const nowSplit = isSplitView()
      if (nowSplit && !prevInSplitView) {
        // 分割に入った → ブロック＋記録開始
        setSplitViewBlocked(true)
        startSplitViewTracking()
      } else if (!nowSplit && prevInSplitView) {
        // 分割を解除した → ブロック解除＋時間記録
        setSplitViewBlocked(false)
        endSplitViewTracking()
      }
      prevInSplitView = nowSplit
    }

    window.addEventListener('resize', check)
    const interval = setInterval(check, 5000)

    return () => {
      window.removeEventListener('resize', check)
      window.removeEventListener('orientationchange', resetBaseline)
      screen.orientation?.removeEventListener('change', resetBaseline)
      clearInterval(interval)
      if (splitViewTimerRef.current) { clearInterval(splitViewTimerRef.current); splitViewTimerRef.current = null }
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.id])

  // Dock・Slide Over（2026-10-23 追加・iPad で確認済み）: Slide Over は画面の上に浮かぶだけで blur も resize も来ない。
  // ただし画面のはしから Dock を引き出した瞬間に、触っていた指が取り消される（touchcancel）。通常のスクロール・入力では来ない（pointercancel のみ）。
  // 念のため、画面のはし（下60px・他40px）から始まった指の touchcancel だけ数える。離脱秒数は分からないので即記録
  useEffect(() => {
    const fromEdge = new Map<number, boolean>()
    const onStart = (e: TouchEvent) => {
      const w = window.innerWidth
      const h = window.innerHeight
      for (const t of Array.from(e.changedTouches)) {
        fromEdge.set(t.identifier, t.clientY > h - 60 || t.clientY < 40 || t.clientX < 40 || t.clientX > w - 40)
      }
    }
    const onEnd = (e: TouchEvent) => { for (const t of Array.from(e.changedTouches)) fromEdge.delete(t.identifier) }
    const onCancel = (e: TouchEvent) => {
      const edge = Array.from(e.changedTouches).some(t => fromEdge.get(t.identifier))
      for (const t of Array.from(e.changedTouches)) fromEdge.delete(t.identifier)
      if (!edge || submittingRef.current) return
      const now = Date.now()
      if (now - lastLeaveCheatRef.current < 2000) return
      lastLeaveCheatRef.current = now
      cheatCountRef.current += 1
      setCheatWarning({ visible: true, count: cheatCountRef.current, eventType: 'dock', durationSeconds: null })
      setContentHidden(true)
      fetch('/api/student/log-cheat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: session.id, eventType: 'dock', durationSeconds: null }),
      }).catch(err => console.error('[logCheat dock] failed:', err))
    }
    document.addEventListener('touchstart', onStart, { passive: true })
    document.addEventListener('touchend', onEnd, { passive: true })
    document.addEventListener('touchcancel', onCancel)
    return () => {
      document.removeEventListener('touchstart', onStart)
      document.removeEventListener('touchend', onEnd)
      document.removeEventListener('touchcancel', onCancel)
    }
  }, [session.id])

  const saveCurrentPage = useCallback(async (page: number) => {
    try {
      await fetch('/api/student/save-page', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: session.id, page }),
      })
    } catch (e) {
      console.error('[saveCurrentPage] failed:', e)
    }
  }, [session.id])

  const handlePageChange = (newPage: number) => {
    setCurrentPage(newPage)
    window.scrollTo({ top: 0, behavior: 'instant' })
    saveCurrentPage(newPage) // fire and forget
  }

  const handleAnswer = (questionId: string, choice: number) => {
    setAnswers((prev) => ({ ...prev, [questionId]: choice }))
  }

  const addWord = (questionId: string, wordIdx: number) => {
    setWordOrders(prev => ({ ...prev, [questionId]: [...(prev[questionId] ?? []), wordIdx] }))
  }
  const removeWord = (questionId: string, pos: number) => {
    setWordOrders(prev => ({ ...prev, [questionId]: (prev[questionId] ?? []).filter((_, i) => i !== pos) }))
  }
  const clearWordOrder = (questionId: string) => {
    setWordOrders(prev => ({ ...prev, [questionId]: [] }))
  }

  const insertWordAtPos = useCallback((qId: string, wordIdx: number, insertPos: number, fromPos?: number) => {
    setWordOrders(prev => {
      const current = [...(prev[qId] ?? [])]
      let pos = insertPos
      if (fromPos !== undefined) {
        current.splice(fromPos, 1)
        if (pos > fromPos) pos--
      }
      current.splice(pos, 0, wordIdx)
      return { ...prev, [qId]: current }
    })
  }, [])

  const removeWordFromOrder = useCallback((qId: string, pos: number) => {
    setWordOrders(prev => {
      const order = [...(prev[qId] ?? [])]
      order.splice(pos, 1)
      return { ...prev, [qId]: order }
    })
  }, [])

  const startWordDrag = useCallback((e: React.PointerEvent, qId: string, wordIdx: number, fromPos?: number) => {
    e.preventDefault()
    pointerMovedRef.current = false
    // バンクからタップしたとき末尾に追加、すでに置いた単語を動かすときは元の位置を基準に
    const defaultDropPos = fromPos !== undefined ? fromPos : (wordOrders[qId] ?? []).length
    dragRef.current = { qId, wordIdx, fromPos, dropPos: defaultDropPos }
    setDragInfo({ qId, wordIdx, fromPos, ghostX: e.clientX, ghostY: e.clientY })
    setDropIndicator({ qId, pos: defaultDropPos })

    const onMove = (ev: PointerEvent) => {
      pointerMovedRef.current = true
      setDragInfo(prev => prev ? { ...prev, ghostX: ev.clientX, ghostY: ev.clientY } : null)
      // drop position detection via pointermove over data-gap elements
      if (!dragRef.current) return
      const chips = Array.from(document.querySelectorAll<HTMLElement>(`[data-wordchip-qid="${dragRef.current.qId}"]`))
      if (chips.length === 0) { dragRef.current.dropPos = 0; setDropIndicator({ qId: dragRef.current.qId, pos: 0 }); return }
      let newPos = chips.length
      for (let i = 0; i < chips.length; i++) {
        const rect = chips[i].getBoundingClientRect()
        if (ev.clientY < rect.bottom + 10 && ev.clientY > rect.top - 10) {
          if (ev.clientX < rect.left + rect.width / 2) { newPos = i; break }
          else { newPos = i + 1 }
        }
      }
      dragRef.current.dropPos = newPos
      setDropIndicator({ qId: dragRef.current.qId, pos: newPos })
    }
    const onUp = () => {
      const d = dragRef.current
      if (d && d.dropPos !== null) insertWordAtPos(d.qId, d.wordIdx, d.dropPos, d.fromPos)
      dragRef.current = null
      setDragInfo(null)
      setDropIndicator(null)
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }, [insertWordAtPos, wordOrders])

  const toggleFlag = (questionId: string) => {
    setFlagged((prev) => {
      const next = new Set(prev)
      if (next.has(questionId)) { next.delete(questionId) } else { next.add(questionId) }
      return next
    })
  }

  const handleDismissWarning = () => {
    setCheatWarning((prev) => ({ ...prev, visible: false }))
    setContentHidden(false)
  }

  const formatTime = (seconds: number) => {
    const m = Math.floor(seconds / 60)
    const s = seconds % 60
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
  }

  const answeredCount = questions.filter((q) => {
    if (q.word_slots) {
      try {
        const ws = JSON.parse(q.word_slots) as { words?: string[]; blanks?: string[] }
        if (ws.blanks) {
          const inputs = fillInputs[q.id] ?? []
          return inputs.length === ws.blanks.length && inputs.every(inp => inp.trim().length > 0)
        }
        return (wordOrders[q.id]?.length ?? 0) === (ws.words?.length ?? 0)
      } catch { return false }
    }
    return answers[q.id] != null
  }).length
  const unansweredCount = questions.filter((q) => {
    if (q.word_slots) {
      try {
        const ws = JSON.parse(q.word_slots) as { words?: string[]; blanks?: string[] }
        if (ws.blanks) {
          const inputs = fillInputs[q.id] ?? []
          return !(inputs.length === ws.blanks.length && inputs.every(inp => inp.trim().length > 0))
        }
        return (wordOrders[q.id]?.length ?? 0) < (ws.words?.length ?? 0)
      } catch { return true }
    }
    return answers[q.id] == null
  }).length
  const flaggedCount = flagged.size
  const timerColor = timeLeft <= 30 ? 'text-red-600' : timeLeft <= 60 ? 'text-orange-500' : 'text-gray-800'
  const cheatEventLabel: Record<string, string> = { tab_leave: 'タブ離脱', app_switch: 'アプリ切替', split_view: '画面分割', dock: 'Dock・Slide Over の操作' }

  // 別端末でテスト中の場合はブロック画面を表示
  if (deviceBlocked) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-red-50 p-4">
        <div className="bg-white rounded-2xl shadow-lg p-8 max-w-sm w-full text-center space-y-4">
          <div className="text-5xl">🚫</div>
          <h2 className="text-xl font-bold text-red-700">別の端末でテストが開かれています</h2>
          <p className="text-gray-600 text-sm leading-relaxed">
            このアカウントは現在、別の端末でテストを受験中です。<br />
            同時に2台以上の端末でテストを開くことはできません。
          </p>
          <p className="text-gray-400 text-xs">
            前の端末を閉じてから約1分後に、こちらでもう一度お試しください。
          </p>
          <a
            href="/student"
            className="block w-full bg-blue-600 text-white py-3 rounded-xl font-semibold hover:bg-blue-700 transition"
          >
            ホームに戻る
          </a>
        </div>
      </div>
    )
  }

  return (
    <div className={`min-h-screen flex flex-col ${test.book_type === '1200' ? 'bg-yellow-300' : test.book_type === '1900' ? 'bg-blue-400' : 'bg-gray-50'}`}>
      {/* 画面分割ブロックオーバーレイ（閉じられない） */}
      {splitViewBlocked && (
        <div className="fixed inset-0 bg-black/80 z-[60] flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl p-8 max-w-sm w-full text-center space-y-4 shadow-2xl">
            <div className="text-5xl">🚫</div>
            <h2 className="text-xl font-bold text-red-700">画面分割が検出されました</h2>
            <p className="text-3xl font-bold text-red-600">{splitViewSeconds}秒 分割中</p>
            <p className="text-gray-600 text-sm leading-relaxed">
              テスト中は画面分割できません（全画面で受けてください）。<br />
              画面分割を解除するとテストに戻れます。
            </p>
            <div className="bg-gray-50 rounded-xl p-3 text-left text-xs text-gray-500 space-y-1">
              <p className="font-medium text-gray-600">解除方法（iPad）</p>
              <p>・画面の境界線を端まで引っ張る</p>
              <p>・または上部の「…」をタップして「フルスクリーン」を選ぶ</p>
              <p>・窓を小さくしているときは、左上の「●●●」から全画面にする（横に別の App があるときも）</p>
              <p>・Safari の左のサイドバーを開いているときは、閉じる</p>
            </div>
            <p className="text-xs text-gray-400">この行動は記録されています</p>
          </div>
        </div>
      )}
      {/* 送信中オーバーレイ */}
      {submitting && (
        <div className="fixed inset-0 bg-white/90 z-50 flex flex-col items-center justify-center gap-4">
          <div className="w-12 h-12 border-4 border-blue-600 border-t-transparent rounded-full animate-spin" />
          {retryCount === 0 ? (
            <>
              <p className="text-lg font-bold text-gray-700">送信中...</p>
              <p className="text-sm text-gray-400">しばらくお待ちください</p>
            </>
          ) : (
            <>
              <p className="text-lg font-bold text-orange-600">再送信中... ({retryCount}/{MAX_RETRIES})</p>
              <p className="text-sm text-gray-400">接続を再試行しています</p>
            </>
          )}
        </div>
      )}

      {/* 送信失敗オーバーレイ */}
      {submitError && !submitting && (
        <div className="fixed inset-0 bg-white/95 z-50 flex flex-col items-center justify-center gap-6 p-6">
          <div className="text-5xl">⚠️</div>
          <div className="text-center space-y-2">
            <p className="text-xl font-bold text-red-700">送信に失敗しました</p>
            <p className="text-sm text-gray-600">
              通信エラーが発生しました。<br />
              <span className="font-semibold text-gray-800">回答はまだ残っています。</span><br />
              もう一度お試しください。
            </p>
            <p className="text-xs text-gray-400">({submitError})</p>
          </div>
          <button
            onClick={() => { setSubmitError(null); submitTest() }}
            className="w-full max-w-xs bg-green-600 text-white py-4 rounded-2xl font-bold text-lg hover:bg-green-700 active:scale-95 transition-all shadow-md"
          >
            もう一度送信する
          </button>
          <p className="text-xs text-gray-400 text-center">
            何度試しても失敗する場合は、先生に知らせてください。
          </p>
        </div>
      )}

      {/* 送信確認ダイアログ */}
      {showSubmitConfirm && (
        <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-2xl p-6 max-w-sm w-full space-y-5 shadow-2xl">
            <div className="text-center">
              <div className="text-5xl mb-3">📝</div>
              <h2 className="text-lg font-bold text-gray-800">回答を送信しますか？</h2>
              <p className="text-sm text-gray-500 mt-2">
                送信後は回答を変更できません。<br />
                よろしければ「送信する」を押してください。
              </p>
              {unansweredCount > 0 && (
                <p className="text-sm text-orange-600 font-medium mt-2">
                  ⚠️ 未回答: {unansweredCount}問
                </p>
              )}
            </div>
            <div className="flex gap-3">
              <button
                onClick={() => { setShowSubmitConfirm(false); submitTest() }}
                className="flex-1 bg-green-600 text-white py-3 rounded-xl font-bold hover:bg-green-700 transition"
              >
                送信する
              </button>
              <button
                onClick={() => setShowSubmitConfirm(false)}
                className="flex-1 bg-gray-100 text-gray-700 py-3 rounded-xl font-semibold hover:bg-gray-200 transition"
              >
                戻る
              </button>
            </div>
          </div>
        </div>
      )}

      {cheatWarning.visible && (
        <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-2xl p-6 max-w-sm w-full space-y-4 shadow-2xl">
            <div className="text-center">
              <div className="text-5xl mb-3">⚠️</div>
              <h2 className="text-lg font-bold text-red-700">不正行為が検出されました</h2>
              <p className="text-sm text-gray-600 mt-2">{cheatEventLabel[cheatWarning.eventType]} が検知されました。この行動は記録されています。</p>
              <p className="text-sm text-red-600 font-medium mt-2">検出回数: {cheatWarning.count}回</p>
              <p className="text-sm text-orange-600 font-medium">
                {cheatWarning.eventType === 'dock'
                  ? 'テスト中は、Dock や Slide Over（別の App を浮かせる画面）を出さないでください'
                  : cheatWarning.durationSeconds !== null
                    ? `${cheatWarning.durationSeconds}秒 離脱していました`
                    : `${cheatLiveSeconds}秒 離脱中...`}
              </p>
            </div>
            <button onClick={handleDismissWarning} className="w-full bg-blue-600 text-white py-3 rounded-xl font-semibold hover:bg-blue-700 transition">テストに戻る</button>
          </div>
        </div>
      )}

      <header className="bg-white border-b border-gray-200 sticky top-0 z-10 shadow-sm">
        <p className="max-w-3xl mx-auto px-4 pt-2 text-center text-sm font-bold text-gray-700 break-words">{test.title}</p>
        <div className="max-w-3xl mx-auto px-4 h-14 flex items-center justify-between">
          <div className="text-sm text-gray-500">
            {(test.mode === 300 || test.mode === 600) && <span className="font-medium">{currentPage} / {totalPages} ページ</span>}
            {currentSectionLabel && <span className="font-medium">セクション {currentSectionLabel}</span>}
          </div>
          <div className={`text-2xl font-bold tabular-nums ${timerColor}`}>{formatTime(timeLeft)}</div>
          <div className="flex items-center gap-3 text-sm text-gray-500">
            {flaggedCount > 0 && <span className="text-yellow-600 font-medium">★ {flaggedCount}</span>}
            <span>{answeredCount} / {questions.length}</span>
          </div>
        </div>
        <div className="h-1 bg-gray-100">
          <div className="h-full bg-blue-500 transition-all duration-1000" style={{ width: `${((test.time_limit - timeLeft) / test.time_limit) * 100}%` }} />
        </div>
      </header>

      {/* 画面分割で止めている間も問題を隠す（2026-10-23：後ろに問題が見えていた） */}
      {contentHidden || splitViewBlocked ? (
        <div className="flex-1 flex items-center justify-center">
          <div className="text-center text-gray-700">
            <p className="text-xl font-medium">問題を表示できません</p>
            <p className="text-sm mt-2">警告を閉じてテストに戻ってください</p>
          </div>
        </div>
      ) : (
        <div className="flex-1 max-w-3xl mx-auto w-full px-4 py-6 space-y-6">
          <div ref={topRef} />
          {/* ★絞り込みモード時のバナー */}
          {showFlaggedOnly && (
            <div className="bg-yellow-50 border border-yellow-300 rounded-xl px-4 py-2.5 flex items-center gap-2 text-sm text-yellow-800">
              <span className="text-yellow-500 font-bold">★</span>
              <span>自信がない <span className="font-bold">{flagged.size}問</span> を表示中です</span>
            </div>
          )}
          {displayQuestions.map((q, pageIndex) => {
            const globalIndex = showFlaggedOnly
              ? questions.findIndex((item) => item.id === q.id)
              : (test.mode === 300 || test.mode === 600)
                ? (currentPage - 1) * QUESTIONS_PER_PAGE + pageIndex
                : currentSection
                ? currentSection.start + pageIndex
                : pageIndex
            const isFlagged = flagged.has(q.id)

            // Section C / D: word_slots あり
            if (q.word_slots) {
              let ws: { words?: string[]; prefix?: string; suffix?: string; blanks?: string[]; sentence?: string } = {}
              try { ws = JSON.parse(q.word_slots) } catch { /* ignore */ }

              // Section D: 空所補充（一つのカッコに一つの入力欄）
              if (ws.blanks) {
                const blanks = ws.blanks
                const sentence = ws.sentence ?? ''
                const parts = sentence.split('(     )')
                const inputs = fillInputs[q.id] ?? new Array(blanks.length).fill('')
                const allFilled = inputs.length === blanks.length && inputs.every(inp => inp.trim().length > 0)
                return (
                  <div key={q.id} className={`rounded-2xl border-2 p-5 transition-colors ${isFlagged ? 'bg-yellow-50 border-yellow-400' : 'bg-white border-gray-200'}`}>
                    <div className="flex items-start gap-3 mb-3">
                      <span className="bg-green-600 text-white text-xs font-bold px-2 py-1 rounded-lg shrink-0 mt-0.5">{globalIndex + 1}</span>
                      <div className="flex-1">
                        <p className="text-gray-500 text-sm leading-relaxed">{q.question_text}</p>
                      </div>
                      <button onClick={() => toggleFlag(q.id)} className={`shrink-0 text-xl transition-colors ${isFlagged ? 'text-yellow-500' : 'text-gray-300 hover:text-yellow-400'}`} title="自信がない">★</button>
                    </div>
                    {/* 英文（カッコ部分を入力欄に置換） */}
                    <div className="bg-gray-50 rounded-xl p-3 text-sm leading-loose">
                      {parts.map((part, pi) => (
                        <span key={pi}>
                          <span className="text-gray-700">{part}</span>
                          {pi < parts.length - 1 && (
                            <input
                              type="text"
                              value={inputs[pi] ?? ''}
                              onChange={(e) => {
                                const val = e.target.value
                                setFillInputs(prev => {
                                  const prevInputs = prev[q.id] ?? new Array(blanks.length).fill('')
                                  const next = [...prevInputs]
                                  next[pi] = val
                                  return { ...prev, [q.id]: next }
                                })
                              }}
                              className="inline-block w-20 text-center border-b-2 border-blue-400 bg-blue-50/40 px-1 py-0.5 text-sm font-medium text-blue-800 focus:outline-none focus:border-blue-600 focus:bg-blue-50 transition mx-0.5 align-baseline rounded-t-sm"
                            />
                          )}
                        </span>
                      ))}
                    </div>
                    {allFilled && (
                      <p className="text-xs text-green-600 font-medium mt-2">✓ 記入完了</p>
                    )}
                  </div>
                )
              }

              // Section C: 並べ替え問題（ドラッグ＆ドロップ）
              const words = ws.words ?? []
              const prefix = ws.prefix ?? ''
              const suffix = ws.suffix ?? ''
              const order = wordOrders[q.id] ?? []
              const placedSet = new Set(order)
              const isComplete = order.length === words.length
              const isDraggingThis = dragInfo?.qId === q.id
              return (
                <div key={q.id} className={`rounded-2xl border-2 p-5 transition-colors ${isFlagged ? 'bg-yellow-50 border-yellow-400' : 'bg-white border-gray-200'}`}>
                  {/* ヘッダー */}
                  <div className="flex items-start gap-3 mb-4">
                    <span className="bg-purple-600 text-white text-xs font-bold px-2 py-1 rounded-lg shrink-0 mt-0.5">{globalIndex + 1}</span>
                    <p className="text-gray-500 text-sm leading-relaxed flex-1">{q.question_text}</p>
                    <button onClick={() => toggleFlag(q.id)} className={`shrink-0 text-xl transition-colors ${isFlagged ? 'text-yellow-500' : 'text-gray-300 hover:text-yellow-400'}`} title="自信がない">★</button>
                  </div>
                  {/* 回答エリア：prefix ＋ ドロップ枠 ＋ suffix */}
                  <div className="flex items-center gap-2 flex-wrap mb-4">
                    {prefix && <span className="font-bold text-gray-800 text-sm whitespace-nowrap">{prefix}</span>}
                    <div className="flex-1 min-h-[52px] border-2 border-dashed border-indigo-300 rounded-xl px-3 py-2 flex flex-wrap items-center gap-1.5 bg-indigo-50/20" style={{ minWidth: '160px' }}>
                      {order.length === 0 && !isDraggingThis && (
                        <span className="text-gray-400 text-sm select-none">ここに語を並べる</span>
                      )}
                      {(() => {
                        const dropPos = (isDraggingThis && dropIndicator?.qId === q.id) ? dropIndicator.pos : -1
                        const fromPos = dragRef.current?.fromPos
                        const result: JSX.Element[] = []
                        order.forEach((wIdx, pos) => {
                          // ゴースト隙間（ヒョコっとよける）
                          if (dropPos === pos) {
                            result.push(
                              <span key={`ghost-${pos}`} className="px-2.5 py-1.5 rounded-lg border-2 border-dashed border-indigo-400 bg-indigo-50 text-indigo-200 text-sm font-medium select-none transition-all duration-150">
                                {words[dragInfo?.wordIdx ?? 0]}
                              </span>
                            )
                          }
                          const isSource = isDraggingThis && fromPos === pos
                          result.push(
                            <button
                              key={pos}
                              data-wordchip-qid={q.id}
                              onPointerDown={(e) => startWordDrag(e, q.id, wIdx, pos)}
                              onClick={() => { if (!pointerMovedRef.current) removeWordFromOrder(q.id, pos) }}
                              className={`px-2.5 py-1.5 rounded-lg border text-sm font-medium cursor-grab active:cursor-grabbing select-none touch-none transition-all duration-150
                                ${isSource ? 'opacity-20 border-dashed border-gray-300 bg-white text-gray-300' : 'bg-white text-gray-800 border-gray-300 shadow-sm hover:border-indigo-400 hover:shadow'}`}
                            >
                              {words[wIdx]}
                            </button>
                          )
                        })
                        if (dropPos === order.length && isDraggingThis) {
                          result.push(
                            <span key="ghost-end" className="px-2.5 py-1.5 rounded-lg border-2 border-dashed border-indigo-400 bg-indigo-50 text-indigo-200 text-sm font-medium select-none transition-all duration-150">
                              {words[dragInfo?.wordIdx ?? 0]}
                            </span>
                          )
                        }
                        return result
                      })()}
                    </div>
                    {suffix && <span className="font-bold text-gray-800 text-sm whitespace-nowrap">{suffix}</span>}
                  </div>
                  {/* 単語バンク */}
                  <div className="bg-gray-100 rounded-xl p-3">
                    <div className="flex flex-wrap gap-2 mb-2">
                      {words.map((word, idx) => {
                        if (placedSet.has(idx)) return null
                        return (
                          <button key={idx}
                            onPointerDown={(e) => startWordDrag(e, q.id, idx)}
                            className="bg-white px-3 py-2 rounded-xl border border-gray-300 text-sm font-medium text-gray-700 cursor-grab active:cursor-grabbing select-none touch-none hover:border-indigo-400 hover:shadow transition-all shadow-sm">
                            {word}
                          </button>
                        )
                      })}
                      {isComplete && (
                        <span className="text-xs text-green-600 font-medium flex items-center gap-1">✓ 並べ替え完了</span>
                      )}
                    </div>
                    <p className="text-xs text-gray-400">ブロックをつかんで動かすか、タップして入れたり戻したりできます。</p>
                    {order.length > 0 && (
                      <button onClick={() => clearWordOrder(q.id)} className="mt-1 text-xs text-gray-400 hover:text-red-500 transition">
                        リセット
                      </button>
                    )}
                  </div>
                </div>
              )
            }

            // 通常の選択問題（Section A / B）
            const validChoices = [
              { num: 1, text: q.choice1 },
              { num: 2, text: q.choice2 },
              { num: 3, text: q.choice3 },
              { num: 4, text: q.choice4 },
              { num: 5, text: q.choice5 },
            ].filter((c) => c.text && c.text !== 'None' && c.text !== 'null')
            const selected = answers[q.id]
            return (
              <div key={q.id} className={`rounded-2xl border-2 p-5 transition-colors ${isFlagged ? 'bg-yellow-50 border-yellow-400' : 'bg-white border-gray-200'}`}>
                <div className="flex items-start gap-3 mb-4">
                  <span className="bg-blue-600 text-white text-xs font-bold px-2 py-1 rounded-lg shrink-0 mt-0.5">{globalIndex + 1}</span>
                  <div className="flex-1 leading-relaxed">
                    {q.question_text.includes('\n') ? (
                      // 複数行：Section B（日本語文＋英文穴埋め）
                      q.question_text.split('\n').map((line, li) => {
                        if (line.includes('(     )')) {
                          // 英文の空欄を（　　　）で表示
                          const parts = line.split('(     )')
                          return (
                            <p key={li} className="text-gray-800 font-medium mt-3">
                              {parts.map((part, pi) => (
                                <span key={pi}>
                                  {part}
                                  {pi < parts.length - 1 && (
                                    <span>（　　　）</span>
                                  )}
                                </span>
                              ))}
                            </p>
                          )
                        }
                        // 日本語ヒント行
                        return (
                          <p key={li} className="text-gray-500 text-sm mb-1">
                            {line}
                          </p>
                        )
                      })
                    ) : (
                      <p className="text-gray-800 font-medium">{q.question_text}</p>
                    )}
                  </div>
                  <button onClick={() => toggleFlag(q.id)} className={`shrink-0 text-xl transition-colors ${isFlagged ? 'text-yellow-500' : 'text-gray-300 hover:text-yellow-400'}`} title="自信がない">★</button>
                </div>
                <div className="space-y-2">
                  {validChoices.map((choice) => (
                    <button key={choice.num} onClick={() => handleAnswer(q.id, choice.num)}
                      className={`w-full text-left px-4 py-3 rounded-xl border-2 transition text-sm font-medium ${selected === choice.num ? 'border-blue-500 bg-blue-50 text-blue-800' : 'border-gray-200 bg-white text-gray-700 hover:border-blue-300 hover:bg-blue-50/50'}`}>
                      <span className="text-gray-400 mr-2 text-xs">{['①','②','③','④','⑤'][choice.num - 1]}</span>
                      {choice.text}
                    </button>
                  ))}
                </div>
              </div>
            )
          })}
          <div className={`sticky bottom-4 ${test.book_type ? 'bg-white rounded-2xl p-2 shadow-md' : ''}`}>
            {/* ★絞り込みモード中のボタン */}
            {showFlaggedOnly ? (
              <div className="flex gap-3">
                <button
                  onClick={() => setShowFlaggedOnly(false)}
                  className="flex-1 bg-white border border-gray-300 text-gray-700 py-4 rounded-2xl font-semibold hover:bg-gray-50 active:bg-gray-200 active:scale-95 transition-all shadow-sm"
                >
                  ← 元に戻る
                </button>
                <button
                  onClick={() => setShowSubmitConfirm(true)}
                  disabled={submitting}
                  className="flex-1 bg-green-600 text-white py-4 rounded-2xl font-bold hover:bg-green-700 active:bg-green-800 active:scale-95 transition-all disabled:opacity-50 shadow-md"
                >
                  {submitting ? '送信中...' : '送信する'}
                </button>
              </div>
            ) : (test.mode === 300 || test.mode === 600) ? (
              /* 300問・600問モード（通常） */
              <div className="flex gap-2">
                {currentPage > 1 && (
                  <button onClick={() => handlePageChange(currentPage - 1)} className="flex-1 bg-white border border-gray-300 text-gray-700 py-4 rounded-2xl font-semibold hover:bg-gray-50 active:bg-gray-200 active:scale-95 transition-all">← 前のページ</button>
                )}
                {currentPage < totalPages ? (
                  <button onClick={() => handlePageChange(currentPage + 1)} className="flex-1 bg-blue-600 text-white py-4 rounded-2xl font-semibold hover:bg-blue-700 active:bg-blue-800 active:scale-95 transition-all shadow-md">次のページ →</button>
                ) : (
                  <>
                    {flaggedCount > 0 && (
                      <button
                        onClick={() => { setShowFlaggedOnly(true); window.scrollTo({ top: 0, behavior: 'instant' }) }}
                        className="bg-yellow-400 text-white px-4 py-4 rounded-2xl font-bold hover:bg-yellow-500 active:scale-95 transition-all shadow-md whitespace-nowrap text-sm"
                      >
                        ★ {flaggedCount}問確認
                      </button>
                    )}
                    <button onClick={() => setShowSubmitConfirm(true)} disabled={submitting} className="flex-1 bg-green-600 text-white py-4 rounded-2xl font-bold hover:bg-green-700 active:bg-green-800 active:scale-95 transition-all disabled:opacity-50 shadow-md">{submitting ? '送信中...' : '回答を送信する'}</button>
                  </>
                )}
              </div>
            ) : sectionPages ? (
              /* 英熟語1000 セクション別ページ */
              <div className="flex gap-2">
                {currentPage > 1 && (
                  <button
                    onClick={() => handlePageChange(currentPage - 1)}
                    className="flex-1 bg-white border border-gray-300 text-gray-700 py-4 rounded-2xl font-semibold hover:bg-gray-50 active:bg-gray-200 active:scale-95 transition-all"
                  >
                    ← セクション {sectionPages[currentPage - 2].label}
                  </button>
                )}
                {currentPage < totalPages ? (
                  <button
                    onClick={() => handlePageChange(currentPage + 1)}
                    className="flex-1 bg-blue-600 text-white py-4 rounded-2xl font-semibold hover:bg-blue-700 active:bg-blue-800 active:scale-95 transition-all shadow-md"
                  >
                    セクション {sectionPages[currentPage].label} →
                  </button>
                ) : (
                  <>
                    {flaggedCount > 0 && (
                      <button
                        onClick={() => { setShowFlaggedOnly(true); window.scrollTo({ top: 0, behavior: 'instant' }) }}
                        className="bg-yellow-400 text-white px-4 py-4 rounded-2xl font-bold hover:bg-yellow-500 active:scale-95 transition-all shadow-md whitespace-nowrap text-sm"
                      >
                        ★ {flaggedCount}問確認
                      </button>
                    )}
                    <button
                      onClick={() => setShowSubmitConfirm(true)}
                      disabled={submitting}
                      className="flex-1 bg-green-600 text-white py-4 rounded-2xl font-bold text-lg hover:bg-green-700 transition disabled:opacity-50 shadow-md"
                    >
                      {submitting ? '送信中...' : '回答を送信する'}
                    </button>
                  </>
                )}
              </div>
            ) : (
              /* 通常モード */
              <div className="flex gap-2">
                {flaggedCount > 0 && (
                  <button
                    onClick={() => { setShowFlaggedOnly(true); window.scrollTo({ top: 0, behavior: 'instant' }) }}
                    className="bg-yellow-400 text-white px-4 py-4 rounded-2xl font-bold hover:bg-yellow-500 active:scale-95 transition-all shadow-md whitespace-nowrap text-sm"
                  >
                    ★ {flaggedCount}問を確認
                  </button>
                )}
                <button onClick={() => setShowSubmitConfirm(true)} disabled={submitting} className="flex-1 bg-green-600 text-white py-4 rounded-2xl font-bold text-lg hover:bg-green-700 transition disabled:opacity-50 shadow-md">{submitting ? '送信中...' : '回答を送信する'}</button>
              </div>
            )}
          </div>
          <div className="h-4" />
        </div>
      )}

      {/* ドラッグ中のゴースト */}
      {dragInfo && (() => {
        const dq = questions.find(q => q.id === dragInfo.qId)
        let ghostWord = '...'
        if (dq?.word_slots) {
          try { ghostWord = (JSON.parse(dq.word_slots) as { words?: string[] }).words?.[dragInfo.wordIdx] ?? '...' } catch { /* ignore */ }
        }
        return (
          <div style={{ position: 'fixed', left: dragInfo.ghostX, top: dragInfo.ghostY, transform: 'translate(-50%, -50%)', zIndex: 9999, pointerEvents: 'none' }}
            className="bg-blue-600 text-white px-3 py-1.5 rounded-lg text-sm font-bold shadow-xl opacity-90 select-none">
            {ghostWord}
          </div>
        )
      })()}
    </div>
  )
}
