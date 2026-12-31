import { seoulDate } from "@/lib/utils"

/**
 * 프로리그 경기 다시보기 (docs/sql/017_pl_match_vods.sql) — 화면 · 서버 공통 규칙.
 * 영상은 저장하지 않고 유튜브 영상 ID만 저장해서 유튜브로 연결한다.
 */

/** 클랜 유튜브 채널 (@TuFClan-p6l) — 영상 목록 RSS는 최신 15개 (라이브 다시보기 · 업로드 영상 모두) */
export const VOD_CHANNEL_ID = "UCue0OmWm-S8T8SQtFUs7dMQ"
export const VOD_CHANNEL_URL = "https://www.youtube.com/@TuFClan-p6l/videos"
export const VOD_FEED_URL = `https://www.youtube.com/feeds/videos.xml?channel_id=${VOD_CHANNEL_ID}`
export const VOD_SQL_NOTICE = "다시보기는 docs/sql/017_pl_match_vods.sql을 Supabase에서 실행한 뒤 쓸 수 있어요."

export type VodSource = "auto" | "manual"
/** 경기 하나의 다시보기. videoId null + manual = 관리자가 '다시보기 없음'으로 둔 경기 (자동 연결 안 함) */
export type MatchVod = { videoId: string | null; title: string | null; source: VodSource }
/** 채널 영상 목록(RSS) 한 줄 */
export type VodEntry = { videoId: string; title: string; published: string }
/** 매칭에 필요한 경기 정보 (PlMatch에서 이것만 씀) */
export type VodMatchLite = { id: string; scheduledAt: string | null; teamA: { name: string }; teamB: { name: string } }

const ID_RE = /^[A-Za-z0-9_-]{11}$/

export function youtubeWatchUrl(videoId: string) {
  return `https://www.youtube.com/watch?v=${videoId}`
}

/** 유튜브 주소(watch?v= · youtu.be · /live/ · /shorts/ · /embed/) 또는 영상 ID → 영상 ID. 아니면 null */
export function parseYoutubeId(input: string): string | null {
  const s = input.trim()
  if (ID_RE.test(s)) return s
  try {
    const u = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`)
    const host = u.hostname.replace(/^(www\.|m\.|music\.)/, "")
    let id: string | null = null
    if (host === "youtu.be") id = u.pathname.slice(1).split("/")[0]
    else if (host === "youtube.com" || host === "youtube-nocookie.com")
      id = u.searchParams.get("v") ?? u.pathname.match(/^\/(?:live|shorts|embed|v)\/([^/?#]+)/)?.[1] ?? null
    return id && ID_RE.test(id) ? id : null
  } catch {
    return null
  }
}

/** 띄어쓰기 · 기호를 빼고 비교 ('만능 브라더스' = '만능브라더스') */
const norm = (s: string) => s.toLowerCase().replace(/[^0-9a-z가-힣]/g, "")

/** 제목 끝의 '20261230' → '2026-12-30' */
export function titleDate(title: string): string | null {
  const m = title.match(/(20\d{2})(\d{2})(\d{2})/)
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null
}

/**
 * 영상 제목 → 경기 id. 규칙: 제목에 'TFPL'이 있고, 제목의 날짜(서울)에 열린 경기 중 팀 이름이 제목에 더 많이 들어간 경기.
 * 팀 이름이 하나도 안 맞거나 두 경기가 똑같이 맞으면 null (애매하면 연결하지 않음 — 관리자가 PL 관리 › 다시보기에서 직접).
 * 팀 이름 하나만 맞아도 연결 (제목 오타 대비: '티르와라트 vs 룡어게인').
 */
export function matchForEntry(entry: VodEntry, matches: VodMatchLite[]): string | null {
  if (!/tfpl/i.test(entry.title)) return null
  const date = titleDate(entry.title)
  if (!date) return null
  const t = norm(entry.title)
  let best: string | null = null
  let bestHit = 0
  let tie = false
  for (const m of matches) {
    if (!m.scheduledAt || seoulDate(new Date(m.scheduledAt)) !== date) continue
    const hit = [m.teamA.name, m.teamB.name].filter((n) => norm(n) && t.includes(norm(n))).length
    if (hit > bestHit) {
      best = m.id
      bestHit = hit
      tie = false
    } else if (hit === bestHit && hit > 0) tie = true
  }
  return bestHit > 0 && !tie ? best : null
}

/** 경기 id → 그 경기로 보이는 영상들 (먼저 올라온 순) */
export function candidatesByMatch(feed: VodEntry[], matches: VodMatchLite[]): Record<string, VodEntry[]> {
  const out: Record<string, VodEntry[]> = {}
  for (const e of feed) {
    const id = matchForEntry(e, matches)
    if (id) (out[id] ??= []).push(e)
  }
  for (const list of Object.values(out)) list.sort((a, b) => a.published.localeCompare(b.published))
  return out
}

/** Supabase: 테이블이 아직 없음 (SQL 실행 전) */
export function isMissingTable(error: { code?: string; message?: string } | null) {
  return !!error && (error.code === "42P01" || error.code === "PGRST205")
}
