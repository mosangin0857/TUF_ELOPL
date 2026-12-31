import "server-only"
import { insertAdminLog } from "@/lib/admin-log"
import { candidatesByMatch, type MatchVod, type VodEntry, type VodMatchLite, type VodSource, VOD_FEED_URL } from "@/lib/pl/vod"
import { createServiceClient } from "@/lib/supabase/service"

/**
 * 프로리그 경기 다시보기 (docs/sql/017_pl_match_vods.sql).
 * 클랜 유튜브 채널 영상 목록(RSS, 최신 15개)을 읽어 아직 다시보기가 없는 경기에 자동으로 연결해 저장한다.
 * RSS는 최신 15개만 주기 때문에 찾은 링크는 DB에 남겨 둔다. 영상이 아니라 유튜브 영상 ID만 저장.
 * ⚠️ pl_ 테이블 쓰기 예외: 자동 연결(syncMatchVods)만 화면을 만들 때 여기서 쓴다 (관리자 변경은 app/pl/actions.ts).
 */

const decode = (s: string) =>
  s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")

/** 채널 영상 목록. fresh = 캐시 없이 지금 읽기 (관리자 '지금 다시 찾기'), 아니면 10분 캐시. 실패하면 빈 목록 */
export async function fetchVodFeed(fresh = false): Promise<VodEntry[]> {
  try {
    const res = await fetch(VOD_FEED_URL, {
      ...(fresh ? { cache: "no-store" as const } : { next: { revalidate: 600 } }),
      signal: AbortSignal.timeout(6000),
    })
    if (!res.ok) return []
    const xml = await res.text()
    const out: VodEntry[] = []
    for (const e of xml.match(/<entry>[\s\S]*?<\/entry>/g) ?? []) {
      const videoId = e.match(/<yt:videoId>([^<]+)<\/yt:videoId>/)?.[1]
      const title = e.match(/<title>([^<]*)<\/title>/)?.[1]
      const published = e.match(/<published>([^<]+)<\/published>/)?.[1]
      if (videoId && title && published) out.push({ videoId, title: decode(title).trim(), published })
    }
    return out
  } catch {
    return []
  }
}

/** 경기 id → 다시보기 (테이블이 없으면 ready: false — 버튼만 안 보이고 화면은 그대로) */
export async function fetchMatchVods(matchIds: string[]): Promise<{ ready: boolean; byMatch: Record<string, MatchVod> }> {
  if (!matchIds.length) return { ready: true, byMatch: {} }
  const { data, error } = await createServiceClient().from("pl_match_vods").select("match_id, video_id, title, source").in("match_id", matchIds)
  if (error) return { ready: false, byMatch: {} }
  const byMatch: Record<string, MatchVod> = {}
  for (const r of data ?? [])
    byMatch[r.match_id as string] = { videoId: (r.video_id as string | null) ?? null, title: (r.title as string | null) ?? null, source: r.source as VodSource }
  return { ready: true, byMatch }
}

/**
 * 저장된 다시보기 + 채널 목록에서 새로 찾은 것 자동 저장. 이미 행이 있는 경기(자동 · 직접 · 없음으로 둔 것)는 건드리지 않음.
 * 한 경기에 영상이 여럿이면(라이브 다시보기 + 사본 등) 먼저 올라온 것. 반환: 경기 id → 다시보기, 채널 목록, 경기 id → 후보, 새로 연결한 수
 */
export async function syncMatchVods(
  matches: VodMatchLite[],
  opts: { fresh?: boolean } = {},
): Promise<{ ready: boolean; byMatch: Record<string, MatchVod>; feed: VodEntry[]; candidates: Record<string, VodEntry[]>; added: number }> {
  const { ready, byMatch } = await fetchMatchVods(matches.map((m) => m.id))
  if (!ready) return { ready, byMatch, feed: [], candidates: {}, added: 0 }
  const feed = await fetchVodFeed(opts.fresh)
  const candidates = candidatesByMatch(feed, matches)
  const rows = Object.entries(candidates)
    .filter(([id]) => !byMatch[id])
    .map(([id, list]) => ({ match_id: id, video_id: list[0].videoId, title: list[0].title.slice(0, 200), source: "auto" as const }))
  if (!rows.length) return { ready, byMatch, feed, candidates, added: 0 }

  // 같은 때 다른 요청이 먼저 넣었거나 관리자가 바꾼 경기는 그대로 (ignoreDuplicates)
  const { data, error } = await createServiceClient()
    .from("pl_match_vods")
    .upsert(rows, { onConflict: "match_id", ignoreDuplicates: true })
    .select("match_id, video_id, title")
  if (error) return { ready, byMatch, feed, candidates, added: 0 }
  for (const r of data ?? []) byMatch[r.match_id as string] = { videoId: r.video_id as string, title: r.title as string, source: "auto" }
  if (data?.length) await insertAdminLog("자동", "PL 다시보기 자동 연결", `${data.length}경기`, data.map((r) => r.title).join(" / ").slice(0, 500))
  return { ready, byMatch, feed, candidates, added: data?.length ?? 0 }
}
