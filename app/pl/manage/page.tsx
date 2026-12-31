import type { Metadata } from "next"
import { PlManage, type ManageTab } from "@/components/pl/manage/pl-manage"
import { AdminRequired } from "@/components/ui/admin-required"
import { DbError } from "@/components/ui/db-error"
import {
  computePlayerLoads,
  fetchActiveMembers,
  fetchClanBjNames,
  fetchCurrentSeason,
  fetchMaps,
  fetchMatchBjs,
  fetchMatches,
  fetchPenalties,
  fetchSeasons,
  fetchTeams,
  sealSubmittedEntries,
} from "@/lib/data/pl"
import { syncMatchVods } from "@/lib/data/pl-vods"
import { getMemberManager } from "@/lib/permissions"

export const metadata: Metadata = { title: "PL 관리" }

const TABS: ManageTab[] = ["matches", "vods", "teams", "penalties", "maps", "seasons"]

/** 프로리그 › PL 관리 — 관리자(admin · super)만. 탭은 관리자에게만 보이고, 주소로 들어와도 여기서 막는다 */
export default async function PlManagePage({ searchParams }: { searchParams: Promise<{ tab?: string; match?: string }> }) {
  if (!(await getMemberManager())) return <AdminRequired />

  const sp = await searchParams
  const tab = TABS.includes(sp.tab as ManageTab) ? (sp.tab as ManageTab) : "matches"

  try {
    const [seasons, season, members] = await Promise.all([fetchSeasons(), fetchCurrentSeason(), fetchActiveMembers()])
    const teams = season ? await fetchTeams(season.id) : []
    const [maps, allMatches] = season ? await Promise.all([fetchMaps(season.id), fetchMatches(season.id, teams, { revealAll: true })]) : [[], []]
    // 팀장이 제출한 명단은 엔트리 공개 전까지 관리자에게도 가린다 (선수는 아예 안 보냄)
    const matches = await sealSubmittedEntries(allMatches)
    const [bj, clanBjs, penalties, vods] = await Promise.all([
      fetchMatchBjs(matches.map((m) => m.id)),
      fetchClanBjNames(),
      season ? fetchPenalties(season.id, allMatches) : Promise.resolve({ ready: false, list: [] }),
      syncMatchVods(allMatches),
    ])
    const load = computePlayerLoads(teams, allMatches)

    return (
      <PlManage
        seasons={seasons}
        season={season}
        teams={teams}
        maps={maps}
        matches={matches}
        members={members}
        bjByMatch={bj.byMatch}
        bjReady={bj.ready}
        clanBjs={clanBjs}
        penalties={penalties}
        vods={{ ready: vods.ready, byMatch: vods.byMatch, candidates: vods.candidates }}
        load={load}
        now={Date.now()}
        initialTab={tab}
        initialMatchId={sp.match}
      />
    )
  } catch (error) {
    return <DbError error={error} />
  }
}
