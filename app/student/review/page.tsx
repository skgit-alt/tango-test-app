import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { canSeeResult } from '@/lib/supabase/types'
import { redirect } from 'next/navigation'
import Link from 'next/link'
import ReviewClient from './ReviewClient'

export default async function ReviewPage({
  searchParams,
}: {
  searchParams: Promise<{ sessionId?: string }>
}) {
  const { sessionId } = await searchParams

  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()

  if (!user) redirect('/auth/login')

  const admin = createAdminClient()

  const { data: student } = await admin
    .from('students')
    .select('id, name, class_name, seat_number')
    .eq('id', user.id)
    .single()

  if (!student) redirect('/auth/login')

  // sessionIdが指定されていればそのセッションを、なければ最新を取得
  // is_submitted=true に限定しない（古いRLSブロック済みデータも対象にする）
  let query = admin
    .from('sessions')
    .select('id, test_id, score, submitted_at, is_practice, tests(title, status, mode, published_classes, published_student_ids)')
    .eq('student_id', student.id)

  if (sessionId) {
    query = query.eq('id', sessionId)
  } else {
    query = query.order('is_submitted', { ascending: false }).order('started_at', { ascending: false }).limit(1)
  }

  const { data: session } = await query.maybeSingle()

  if (!session) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-blue-50 p-4">
        <div className="bg-white rounded-2xl shadow p-8 text-center max-w-sm w-full space-y-3">
          <p className="text-gray-600">回答データがありません</p>
          <Link prefetch={false} href="/student" className="text-blue-600 text-sm hover:underline">ホームに戻る</Link>
        </div>
      </div>
    )
  }

  const test = session.tests as {
    title: string; status: string; mode: number
    published_classes: string[] | null; published_student_ids: string[] | null
  } | null

  const isPractice = (session as any).is_practice === true
  if (!isPractice && (!test || !canSeeResult(test, student.class_name, student.id))) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-blue-50 p-4">
        <div className="bg-white rounded-2xl shadow p-8 text-center max-w-sm w-full space-y-3">
          <div className="text-4xl">🔒</div>
          <p className="text-gray-700 font-medium">結果が公開されるまで確認できません</p>
          <Link prefetch={false} href="/student/waiting-result" className="text-blue-600 text-sm hover:underline">
            待ち画面に戻る
          </Link>
        </div>
      </div>
    )
  }

  const { data: rawAnswers } = await admin
    .from('answers')
    .select('question_id, selected_answer, is_correct, flagged, questions(*)')
    .eq('session_id', session.id)

  // student_answer_text は別クエリで取得（キャッシュ未更新でも本体が壊れないように）
  let answerTextMap: Record<string, string | null> = {}
  try {
    const { data: textRows } = await admin
      .from('answers')
      .select('question_id, student_answer_text')
      .eq('session_id', session.id)
    if (textRows) {
      for (const r of textRows as any[]) {
        answerTextMap[r.question_id] = r.student_answer_text ?? null
      }
    }
  } catch { /* schema cache 未更新時はスキップ */ }

  const answers = ((rawAnswers ?? []) as any[])
    .filter((a) => a.questions)
    .sort((a, b) => (a.questions?.order_num ?? 0) - (b.questions?.order_num ?? 0))
    .map((a) => ({
      question_id: a.question_id,
      selected_answer: a.selected_answer,
      is_correct: a.is_correct,
      flagged: (a.flagged ?? false) as boolean,
      order_num: a.questions.order_num,
      question_text: a.questions.question_text,
      choice1: a.questions.choice1,
      choice2: a.questions.choice2,
      choice3: a.questions.choice3,
      choice4: a.questions.choice4,
      choice5: a.questions.choice5,
      correct_answer: a.questions.correct_answer,
      points: a.questions.points,
      word_slots: a.questions.word_slots ?? null,
      student_answer_text: answerTextMap[a.question_id] ?? null,
    }))

  const backUrl = sessionId ? `/student/result?sessionId=${sessionId}` : '/student/result'

  // 答え合わせの期限を計算（提出日 + 30日）
  const submittedAt = session.submitted_at ? new Date(session.submitted_at) : null
  const expiryDate = submittedAt
    ? new Date(submittedAt.getTime() + 30 * 24 * 60 * 60 * 1000)
    : null
  const daysLeft = expiryDate
    ? Math.ceil((expiryDate.getTime() - Date.now()) / (24 * 60 * 60 * 1000))
    : null
  const expiryLabel = expiryDate
    ? expiryDate.toLocaleDateString('ja-JP', { month: 'numeric', day: 'numeric' })
    : null

  // 期限切れ かつ 答案なし → 削除済みとして専用メッセージ表示
  if (daysLeft !== null && daysLeft <= 0 && answers.length === 0) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-blue-50 p-4">
        <div className="bg-white rounded-2xl shadow p-8 text-center max-w-sm w-full space-y-3">
          <div className="text-4xl">📅</div>
          <p className="text-gray-700 font-medium">見直し期間が終了しました</p>
          <p className="text-sm text-gray-500">
            答え合わせのデータは提出から30日後に自動削除されます。<br />
            点数は引き続き結果ページで確認できます。
          </p>
          <Link prefetch={false} href={backUrl} className="text-blue-600 text-sm hover:underline">結果に戻る</Link>
        </div>
      </div>
    )
  }

  return (
    <div>
      {/* 期限バナー */}
      {expiryLabel && (
        <div className={`mx-4 mt-4 rounded-xl px-4 py-3 text-sm text-center ${
          daysLeft !== null && daysLeft <= 7
            ? 'bg-orange-50 border border-orange-200 text-orange-700'
            : 'bg-blue-50 border border-blue-200 text-blue-700'
        }`}>
          {daysLeft !== null && daysLeft <= 7
            ? `⚠️ この答え合わせは ${expiryLabel}（あと${Math.max(daysLeft, 0)}日）で見られなくなります`
            : `📅 この答え合わせは ${expiryLabel} まで見られます`}
        </div>
      )}
      <ReviewClient
        answers={answers}
        testTitle={test.title}
        score={session.score ?? 0}
        backUrl={backUrl}
      />
    </div>
  )
}
