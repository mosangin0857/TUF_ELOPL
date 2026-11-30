import { type NextRequest, NextResponse } from "next/server"
import { fetchCurrentSeason, fetchMaps, fetchMatches, fetchTeams } from "@/lib/data/pl"
import type { PlSetPlayer } from "@/lib/types"
import { seoulDate, seoulTime } from "@/lib/utils"

/**
 * TUF Scoreboard 앱(방송용 스코어보드, 레포 mosangin0857/TUF_Scoreboard)의 '프로리그 엔트리 연동' 버튼이 읽는 공개 조회.
 * 인증 없음 · 읽기만. 엔트리(선수)는 사이트 화면과 똑같이 공개 시각 전이면 비워서 내보낸다(fetchMatches의 entriesVisibleAt).
 *
 * GET /api/pl/scoreboard?date=YYYY-MM-DD   (date 생략 = 오늘, 한국 시간)
 * 응답: { date, season, maps: string[], matches: [{ code, teamA, teamB, time, status, entryRevealAt, entriesVisible,
 *        sets: [{ setNo, isAce, format, map, tier, a: [{ name, race }], b: [...], winner }] }] }
 */

export const dynamic = "force-dynamic"

const DATE = /^\d{4}-\d{2}-\d{2}$/

const player = (p: PlSetPlayer) => ({ name: p.name, race: p.race ?? "" })

export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams.get("date") ?? ""
  const date = DATE.test(q) ? q : seoulDate()
  try {
    const season = await fetchCurrentSeason()
    if (!season) return out({ date, season: null, maps: [], matches: [] })
    const teams = await fetchTeams(season.id)
    const [maps, all] = await Promise.all([fetchMaps(season.id), fetchMatches(season.id, teams)])

    const matches = all
      .filter((m) => m.scheduledAt && seoulDate(new Date(m.scheduledAt)) === date && m.status !== "canceled")
      .sort((a, b) => (a.scheduledAt ?? "").localeCompare(b.scheduledAt ?? ""))
      .map((m) => ({
        code: m.code,
        teamA: m.teamA.name,
        teamB: m.teamB.name,
        time: m.scheduledAt ? seoulTime(m.scheduledAt) : "",
        status: m.status,
        entryRevealAt: m.entryRevealAt,
        entriesVisible: m.entriesVisible,
        sets: m.sets.map((s) => ({
          setNo: s.setNo,
          isAce: s.isAce,
          format: s.format,
          // 지정 세트를 아직 안 골랐으면 맵이 없을 수 있다
          map: s.mapName ?? "",
          // 티어 세트 · ACE 추첨 티어 (1~4, 없으면 null) — 스코어보드 1에 '옥타곤 (2티어)'처럼 표시
          tier: s.tier,
          a: s.playersA.map(player),
          b: s.playersB.map(player),
          winner: s.winner,
        })),
      }))

    return out({ date, season: season.name, maps: maps.map((m) => m.name), matches })
  } catch (err) {
    console.error("[api/pl/scoreboard]", err)
    return NextResponse.json({ error: "프로리그 정보를 읽지 못했습니다" }, { status: 500 })
  }
}

// 방송 시작 전 여러 BJ가 동시에 눌러도 DB를 덜 읽도록 CDN에 잠깐(15초) 캐시. 엔트리 공개 직후에도 15초 안에 반영된다.
function out(body: unknown) {
  return NextResponse.json(body, { headers: { "Cache-Control": "public, s-maxage=15, stale-while-revalidate=15" } })
}
