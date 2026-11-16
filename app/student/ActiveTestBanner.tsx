'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { createClient } from '@/lib/supabase/client'

type MySession = {
  id: string
  test_id: string
  is_submitted: boolean
  score: number | null
} | null

type ActiveTest = {
  id: string
  title: string
  mode: number
  status: string
  open_classes: string[] | null
  published_classes?: string[] | null
  published_student_ids?: string[] | null
  book_type?: string | null
  mySession?: MySession
  _canSeeResult?: boolean
}

function cardColor(mode: number, bookType?: string | null): string {
  if (mode === 50) return 'bg-blue-600'
  if (mode === 300) return bookType === '1200' ? 'bg-yellow-500' : 'bg-orange-500'
  if (mode === 600) return bookType === '1200' ? 'bg-yellow-500' : 'bg-violet-600'
  if (mode === 40 || mode === 45 || mode === 55) return 'bg-pink-600'
  return 'bg-green-600'
}

function TestCard({ test, studentClass }: { test: ActiveTest; studentClass: string }) {
  const session = test.mySession ?? null
  const submitted = session?.is_submitted ?? false
  const canSee = test._canSeeResult ?? false
  const bgColor = cardColor(test.mode, test.book_type)

  // ボタンの内容を決定
  let button: React.ReactNode

  if (submitted && canSee) {
    // 結果が公開されている → 結果を見る
    button = (
      <Link prefetch={false}
        href={`/student/result?sessionId=${session!.id}`}
        className="block w-full bg-white py-2 rounded-xl font-bold text-center text-xs hover:opacity-90 active:scale-95 transition-all text-blue-700"
      >
        📊 結果を見る →
      </Link>
    )
  } else if (submitted && !canSee) {
    // 提出済みだが未公開 → 採点待ち
    button = (
      <Link prefetch={false}
        href="/student/waiting-result"
        className="block w-full bg-white/80 py-2 rounded-xl font-bold text-center text-xs text-gray-500 cursor-default"
      >
        ⏳ 採点待ち...
      </Link>
    )
  } else if (session && !submitted) {
    // 開始したが未提出 → 再開
    button = (
      <Link prefetch={false}
        href="/student/test"
        className="block w-full bg-white py-2 rounded-xl font-bold text-center text-xs hover:opacity-90 active:scale-95 transition-all text-orange-700"
      >
        ▶ テスト再開 →
      </Link>
    )
  } else {
    // 未開始 → 開始ページへ
    button = (
      <Link prefetch={false}
        href={`/student/waiting?testId=${test.id}`}
        className="block w-full bg-white py-2 rounded-xl font-bold text-center text-xs hover:opacity-90 active:scale-95 transition-all text-gray-800"
      >
        テストを開始 →
      </Link>
    )
  }

  // ステータスラベル
  let statusLabel: string
  if (submitted && canSee) {
    statusLabel = '✅ 結果公開中'
  } else if (submitted) {
    statusLabel = '📝 提出済み'
  } else {
    statusLabel = '✅ 受付中'
  }

  return (
    <div className={`rounded-2xl p-4 text-white flex flex-col gap-3 ${bgColor}`}>
      <div>
        <p className="text-xs opacity-80 mb-0.5">{statusLabel}</p>
        <p className="font-bold text-sm leading-snug">{test.title}</p>
        <p className="text-xs mt-0.5 opacity-80">{test.mode === 55 ? '英熟語1000（50問）' : test.mode === 45 ? '英熟語1000（45問）' : test.mode === 40 ? '英熟語1000（40問）' : `${test.mode}問`}モード</p>
      </div>
      {button}
    </div>
  )
}

export default function ActiveTestBanner({
  studentClass,
  initialTests,
}: {
  studentClass: string
  initialTests: ActiveTest[]
}) {
  const [tests, setTests] = useState<ActiveTest[]>(initialTests)

  // 2026-11-17 Vercel の計算の時間が上限近くになったため軽くした（前は2秒ごとに、隠れたタブでも問い合わせていた）。
  // ・先生がテストを開始・変更したら、Supabase Realtime の知らせですぐ確認する（知らせは Vercel を通らない）
  // ・念のための確認は15秒ごと。画面を見ていない間と、10分さわっていない間は止める（Realtime の知らせは届く）
  // ・画面に戻ったとき・しばらくぶりにさわったときは、すぐ確認する
  useEffect(() => {
    let cancelled = false
    let lastPoll = 0
    let lastTouch = Date.now()
    let soonTimer: ReturnType<typeof setTimeout> | null = null
    const FALLBACK_MS = 15_000
    const IDLE_MS = 10 * 60_000
    const poll = async () => {
      if (cancelled) return
      lastPoll = Date.now()
      try {
        const res = await fetch('/api/student/active-test', { cache: 'no-store' })
        if (!res.ok) return
        const data: ActiveTest[] = await res.json()
        if (!cancelled) setTests(data ?? [])
      } catch (e) {
        console.error('[ActiveTestBanner] poll error:', e)
      }
    }
    // Realtime の知らせが続けて来ても、1回の確認にまとめる
    const pollSoon = () => {
      if (soonTimer) return
      soonTimer = setTimeout(() => { soonTimer = null; poll() }, 500)
    }
    const idle = () => Date.now() - lastTouch > IDLE_MS
    const tick = () => {
      if (document.visibilityState !== 'visible' || idle()) return
      if (Date.now() - lastPoll >= FALLBACK_MS - 500) poll()
    }
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return
      lastTouch = Date.now()
      poll()
    }
    const onTouch = () => {
      const wasIdle = idle()
      lastTouch = Date.now()
      if (wasIdle && Date.now() - lastPoll > FALLBACK_MS) poll()
    }

    // 初回はすぐ確認（予約開始の時刻を過ぎていれば、この確認で開始される）
    poll()
    const interval = setInterval(tick, FALLBACK_MS)
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('pointerdown', onTouch)
    window.addEventListener('keydown', onTouch)

    const supabase = createClient()
    const channel = supabase
      .channel('active-test-banner')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tests' }, () => {
        if (!cancelled) pollSoon()
      })
      .subscribe()

    return () => {
      cancelled = true
      clearInterval(interval)
      if (soonTimer) clearTimeout(soonTimer)
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('pointerdown', onTouch)
      window.removeEventListener('keydown', onTouch)
      supabase.removeChannel(channel)
    }
  }, [])

  // APIが既にフィルタリング済みだが、万が一のフォールバック
  const activeTests = tests.filter((t) => ['waiting', 'open'].includes(t.status))
  const tests50 = activeTests.filter((t) => t.mode === 50)
  const tests300 = activeTests.filter((t) => t.mode === 300)
  const testsOther = activeTests.filter((t) => t.mode !== 50 && t.mode !== 300 && t.mode !== 600)

  if (activeTests.length === 0) return null

  // 50問と300問が両方ある場合は2列グリッド＋20問テストを下に追加
  if (tests50.length > 0 && tests300.length > 0) {
    return (
      <div className="space-y-3">
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-3">
            <p className="text-xs font-bold text-gray-500 px-1">⚡ Ⅱ類50問テスト</p>
            {tests50.map((test) => (
              <TestCard key={test.id} test={test} studentClass={studentClass} />
            ))}
          </div>
          <div className="space-y-3">
            <p className="text-xs font-bold text-gray-500 px-1">📝 300問テスト</p>
            {tests300.map((test) => (
              <TestCard key={test.id} test={test} studentClass={studentClass} />
            ))}
          </div>
        </div>
        {testsOther.length > 0 && (
          <div className="space-y-3">
            {testsOther.map((test) => (
              <TestCard key={test.id} test={test} studentClass={studentClass} />
            ))}
          </div>
        )}
      </div>
    )
  }

  // それ以外は1列で全て表示
  return (
    <div className="space-y-3">
      {activeTests.map((test) => (
        <TestCard key={test.id} test={test} studentClass={studentClass} />
      ))}
    </div>
  )
}
