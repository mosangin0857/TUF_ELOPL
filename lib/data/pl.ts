import "server-only"
import { AUTO_PICK_SUM, FORMAT_SIZE, GAME_LIMITS, LOAD_DEDUCT_PER_GAME, type PenaltyKind, pickDeadline, SAENGCON_FORMAT, SAENGCON_LABEL, SAENGCON_MAP, isCounted, isEntrySubmitLog, isMissingColumn, matchCode, pickSide, TBD_TEAM_COLOR, matchScore, REGULAR_STAGES, type PlMatchStatus, type PlPickBy, type PlRace, type PlSetFormat, type PlSide, type PlStage, type PlTeamRole } from "@/lib/pl/rules"
import { soopStationUrl } from "@/lib/soop"
import { createServiceClient } from "@/lib/supabase/service"
import type { PlMatch, PlPenalty, PlPlayerLoad, PlPlayerStat, PlSeason, PlSet, PlSetPlayer, PlTeam, PlTeamMember, PlTeamStanding, Race, TeamIntro, TeamStanding, Tier, UpcomingMatch } from "@/lib/types"
import { seoulDate, seoulTime } from "@/lib/utils"

/**
 * 프로리그 조회 (docs/sql/005_pl_league.sql). 세트 출전 선수(pl_set_players)는 anon 조회 정책이 없어서 서버 키로 읽고,
 * 엔트리 공개 전이면 여기서 비워서 내보낸다. 팀 순위 · 개인 순위는 저장하지 않고 경기 결과로 계산한다.
 */

type SeasonRow = { id: string; name: string; is_current: boolean; win_points: number; started_on: string | null; ended_on: string | null }

function toSeason(r: SeasonRow): PlSeason {
  return { id: r.id, name: r.name, isCurrent: r.is_current, winPoints: r.win_points, startedOn: r.started_on, endedOn: r.ended_on }
}

export async function fetchSeasons(): Promise<PlSeason[]> {
  const { data, error } = await createServiceClient().from("pl_seasons").select("*").order("created_at", { ascending: false })
  if (error) throw new Error(`pl_seasons 조회 실패: ${error.message}`)
  return ((data ?? []) as SeasonRow[]).map(toSeason)
}

/** 화면에 보여줄 시즌 (is_current). 없으면 null */
export async function fetchCurrentSeason(): Promise<PlSeason | null> {
  const { data, error } = await createServiceClient().from("pl_seasons").select("*").eq("is_current", true).maybeSingle()
  if (error) throw new Error(`pl_seasons 조회 실패: ${error.message}`)
  return data ? toSeason(data as SeasonRow) : null
}

type TeamRow = {
  id: string
  name: string
  color: string
  slogan: string | null
  sort_order: number
  pl_team_members: {
    id: string
    member_id: string
    role: PlTeamRole
    joined_on: string
    left_on: string | null
    is_extra?: boolean
    members: { name: string; race: Race; tier: Tier } | null
  }[]
}

const ROLE_ORDER: Record<PlTeamRole, number> = { captain: 0, vice: 1, player: 2 }

export async function fetchTeams(seasonId: string): Promise<PlTeam[]> {
  const select = (withExtra: boolean) =>
    createServiceClient()
      .from("pl_teams")
      .select(`id, name, color, slogan, sort_order, pl_team_members(id, member_id, role, joined_on, left_on, ${withExtra ? "is_extra, " : ""}members(name, race, tier))`)
      .eq("season_id", seasonId)
      .order("sort_order", { ascending: true })
      .order("name", { ascending: true })
  let { data, error } = await select(true)
  // 011_pl_penalties.sql 실행 전이면 추가 드래프트 표시 없이
  if (isMissingColumn(error, "is_extra")) ({ data, error } = await select(false))
  if (error) throw new Error(`pl_teams 조회 실패: ${error.message}`)

  return ((data ?? []) as unknown as TeamRow[]).map((t) => ({
    id: t.id,
    name: t.name,
    color: t.color,
    slogan: t.slogan,
    sortOrder: t.sort_order,
    members: t.pl_team_members
      .map(
        (m): PlTeamMember => ({
          id: m.id,
          memberId: m.member_id,
          name: m.members?.name ?? "(삭제된 클랜원)",
          race: m.members?.race ?? "T",
          tier: m.members?.tier ?? 4,
          role: m.role,
          joinedOn: m.joined_on,
          leftOn: m.left_on,
          isExtra: m.is_extra ?? false,
        }),
      )
      .sort((a, b) => Number(a.leftOn !== null) - Number(b.leftOn !== null) || ROLE_ORDER[a.role] - ROLE_ORDER[b.role] || a.name.localeCompare(b.name, "ko")),
  }))
}

export async function fetchMaps(seasonId: string): Promise<{ id: string; name: string }[]> {
  const { data, error } = await createServiceClient()
    .from("pl_maps")
    .select("id, name")
    .eq("season_id", seasonId)
    .order("sort_order", { ascending: true })
    .order("name", { ascending: true })
  if (error) throw new Error(`pl_maps 조회 실패: ${error.message}`)
  return (data ?? []) as { id: string; name: string }[]
}

type MatchRow = {
  id: string
  stage: PlStage
  match_no: number | null
  team_a_id: string | null
  team_b_id: string | null
  /** 010 실행 전이면 undefined */
  team_a_label?: string | null
  team_b_label?: string | null
  scheduled_at: string | null
  status: PlMatchStatus
  forfeit_winner: PlSide | null
  entry_reveal_at: string | null
  note: string | null
  pl_sets: {
    id: string
    set_no: number
    is_ace: boolean
    /** 013 실행 전이면 undefined */
    mvp_member_id?: string | null
    format: PlSetFormat
    map_name: string | null
    pick_by: PlPickBy | null
    solo_map: string | null
    picked_at: string | null
    tier?: number | null
    tier_sum?: number | null
    winner: PlSide | null
    pl_set_players: { side: PlSide; slot: number; race: PlRace | null; member_id: string; members: { name: string } | null }[]
  }[]
}

/**
 * 지정 세트 자동 확정: 홈 지정 마감(엔트리 마감 2시간 전)이 지났는데 지정 팀이 고르지 않은 세트는 생컨 · 티어합 5로 정한다 (룰북 2-5).
 * 두 팀 모두 그 뒤 엔트리 마감까지 그 세트 선수를 낼 수 있다.
 * 따로 예약 작업 없이 경기를 읽을 때 처리하고(한 번 정해지면 picked_at이 있어 다시 안 함), 제출 기록에 '자동'으로 남긴다.
 */
async function settleExpiredPicks(rows: MatchRow[], now = Date.now()) {
  const supabase = createServiceClient()
  for (const m of rows) {
    if (m.status !== "scheduled" && m.status !== "postponed") continue
    const deadline = pickDeadline(m.entry_reveal_at)
    if (!deadline || new Date(deadline).getTime() > now) continue
    for (const s of m.pl_sets) {
      if (!s.pick_by || s.picked_at || s.is_ace) continue
      const update = { format: SAENGCON_FORMAT, map_name: SAENGCON_MAP, tier: null, tier_sum: AUTO_PICK_SUM, picked_at: deadline }
      const { data } = await supabase.from("pl_sets").update(update).eq("id", s.id).is("picked_at", null).select("id")
      if (!data?.length) continue
      Object.assign(s, update)
      await supabase.from("pl_entry_logs").insert({
        match_id: m.id,
        side: pickSide(s.pick_by),
        member_id: null,
        actor_name: "자동",
        action: `${s.set_no}세트 홈 지정 마감까지 선택 없음 → ${SAENGCON_LABEL} · ${SAENGCON_MAP} · 티어합 ${AUTO_PICK_SUM} 자동 확정`,
      })
    }
  }
}

/** 팀장 · 부팀장이 엔트리를 제출한 쪽 (경기 id → A/B) */
async function fetchSubmittedSides(matchIds: string[]): Promise<Map<string, Set<PlSide>>> {
  const out = new Map<string, Set<PlSide>>()
  if (!matchIds.length) return out
  const { data } = await createServiceClient().from("pl_entry_logs").select("match_id, side, action").in("match_id", matchIds)
  for (const r of data ?? []) {
    if (!isEntrySubmitLog(r.action as string)) continue
    const set = out.get(r.match_id as string) ?? new Set<PlSide>()
    set.add(r.side as PlSide)
    out.set(r.match_id as string, set)
  }
  return out
}

/** 이 경기에서 지금 가려야 하는 쪽: 엔트리 공개 전이고 팀장이 제출한 쪽 (결과 저장 서버 검사용) */
export async function sealedSides(matchId: string, status: PlMatchStatus, entryRevealAt: string | null): Promise<Set<PlSide>> {
  if (entriesVisibleAt(status, entryRevealAt)) return new Set()
  return (await fetchSubmittedSides([matchId])).get(matchId) ?? new Set()
}

/**
 * PL 관리용: 팀장이 제출한 쪽 명단은 엔트리 공개 전까지 관리자에게도 가린다.
 * 그 쪽 선수를 비워서 내보내고(화면 · 브라우저에 아예 안 감) 제출한 세트 수만 sealed에 남긴다.
 * matches는 revealAll로 읽은 목록.
 */
export async function sealSubmittedEntries(matches: PlMatch[], now = Date.now()): Promise<PlMatch[]> {
  const pending = matches.filter((m) => !entriesVisibleAt(m.status, m.entryRevealAt, now))
  const submitted = await fetchSubmittedSides(pending.map((m) => m.id))
  return matches.map((m) => {
    const sides = submitted.get(m.id)
    if (!sides?.size || entriesVisibleAt(m.status, m.entryRevealAt, now)) return m
    const sealed: NonNullable<PlMatch["sealed"]> = {}
    const entrySets = m.sets.filter((s) => !s.isAce)
    for (const side of sides) {
      const filled = entrySets.filter((s) => !(s.pickBy && !s.pickedAt) && (side === "A" ? s.playersA : s.playersB).length === FORMAT_SIZE[s.format]).length
      sealed[side] = { filled, total: entrySets.length }
    }
    return {
      ...m,
      sealed,
      sets: m.sets.map((s) => (s.isAce ? s : { ...s, playersA: sealed.A ? [] : s.playersA, playersB: sealed.B ? [] : s.playersB })),
    }
  })
}

/** 엔트리(세트 출전 선수) 공개 여부: 공개 시각이 지났거나, 경기가 시작 · 종료됐으면 공개 */
export function entriesVisibleAt(status: PlMatchStatus, entryRevealAt: string | null, now = Date.now()) {
  if (status === "live" || status === "done" || status === "forfeit") return true
  return entryRevealAt !== null && new Date(entryRevealAt).getTime() <= now
}

/**
 * 시즌 경기 전체 (일정순). revealAll이면 공개 전 엔트리도 채운다 (관리자 · 엔트리 제출 화면 전용).
 */
export async function fetchMatches(seasonId: string, teams: PlTeam[], { revealAll = false } = {}): Promise<PlMatch[]> {
  const opt = { labels: true, mvp: true }
  const select = () =>
    createServiceClient()
      .from("pl_matches")
      .select(
        `id, stage, match_no, team_a_id, team_b_id, ${opt.labels ? "team_a_label, team_b_label, " : ""}scheduled_at, status, forfeit_winner, entry_reveal_at, note, pl_sets(id, set_no, is_ace, format, map_name, pick_by, solo_map, picked_at, tier, tier_sum, winner, ${opt.mvp ? "mvp_member_id, " : ""}pl_set_players(side, slot, race, member_id, members(name)))`,
      )
      .eq("season_id", seasonId)
  let { data, error } = await select()
  // 010(미정 팀 표시 이름) · 013(세트 MVP) 실행 전이면 그 컬럼 없이 다시 읽는다
  for (let i = 0; i < 2 && error; i++) {
    if (isMissingColumn(error, "mvp_member_id")) opt.mvp = false
    else if (isMissingColumn(error, "team_a_label")) opt.labels = false
    else break
    ;({ data, error } = await select())
  }
  if (error) throw new Error(`pl_matches 조회 실패: ${error.message}`)
  await settleExpiredPicks((data ?? []) as unknown as MatchRow[])

  const teamById = new Map(teams.map((t) => [t.id, t]))
  const teamRef = (id: string | null, label: string | null | undefined) => {
    if (!id) return { id: "", name: label?.trim() || "미정", color: TBD_TEAM_COLOR, tbd: true }
    const t = teamById.get(id)
    return { id, name: t?.name ?? "(삭제된 팀)", color: t?.color ?? TBD_TEAM_COLOR, tbd: false }
  }

  const matches = ((data ?? []) as unknown as MatchRow[]).map((m): PlMatch => {
    const visible = entriesVisibleAt(m.status, m.entry_reveal_at)
    const sets: PlSet[] = [...m.pl_sets]
      .sort((a, b) => a.set_no - b.set_no)
      .map((s) => {
        const players = (side: PlSide): PlSetPlayer[] =>
          visible || revealAll
            ? s.pl_set_players
                .filter((p) => p.side === side)
                .sort((a, b) => a.slot - b.slot)
                .map((p) => ({ memberId: p.member_id, name: p.members?.name ?? "(삭제된 클랜원)", race: p.race, slot: p.slot }))
            : []
        return {
          id: s.id,
          setNo: s.set_no,
          isAce: s.is_ace,
          format: s.format,
          mapName: s.map_name,
          pickBy: s.pick_by,
          soloMap: s.solo_map,
          pickedAt: s.picked_at,
          tier: (s.tier ?? null) as Tier | null,
          tierSum: s.tier_sum ?? null,
          winner: s.winner,
          playersA: players("A"),
          playersB: players("B"),
          mvpId: visible || revealAll ? (s.mvp_member_id ?? null) : null,
        }
      })
    // 엔트리 제출 현황: 공개 전이라 선수는 비워도 채운 세트 수는 원래 행에서 센다
    const entrySets = m.pl_sets.filter((s) => !s.is_ace)
    const filledOf = (side: PlSide) =>
      entrySets.filter((s) => !(s.pick_by && !s.picked_at) && s.pl_set_players.filter((p) => p.side === side).length === FORMAT_SIZE[s.format]).length
    const entryStatus = { A: { filled: filledOf("A"), total: entrySets.length }, B: { filled: filledOf("B"), total: entrySets.length } }
    const score = matchScore(
      m.stage,
      m.status,
      m.forfeit_winner,
      sets.map((s) => s.winner),
    )
    return {
      id: m.id,
      stage: m.stage,
      matchNo: m.match_no,
      code: matchCode(m.stage, m.match_no),
      teamA: teamRef(m.team_a_id, m.team_a_label),
      teamB: teamRef(m.team_b_id, m.team_b_label),
      scheduledAt: m.scheduled_at,
      status: m.status,
      forfeitWinner: m.forfeit_winner,
      entryRevealAt: m.entry_reveal_at,
      entryStatus,
      note: m.note,
      scoreA: score.a,
      scoreB: score.b,
      winner: score.winner,
      entriesVisible: visible,
      sets,
    }
  })

  return sortMatches(matches)
}

const STAGE_ORDER: Record<PlStage, number> = { R1: 0, R2: 1, R3: 2, PO: 3, FINAL: 4 }

/** 일정순: 단계 → 매치 번호 → 일시 */
export function sortMatches(list: PlMatch[]) {
  return [...list].sort(
    (a, b) =>
      STAGE_ORDER[a.stage] - STAGE_ORDER[b.stage] ||
      (a.matchNo ?? 0) - (b.matchNo ?? 0) ||
      (a.scheduledAt ?? "").localeCompare(b.scheduledAt ?? ""),
  )
}

/**
 * 팀 순위 — 정규 라운드(1R~3R) 종료 · 몰수 경기만. 룰북 6-1 (운영진 확정 2026-10-12):
 * 승점(승 − 패) → 승리수 → 패널티(적을수록 위) → 세트 득실 → 승자승(동률 팀끼리 경기의 승점 → 그 경기들의 세트 득실) → 다득 세트 → 이름
 * 승자승까지 같으면 룰북은 슈퍼에이스결정전 (사이트는 다득 세트 · 이름 순으로 임시 표시).
 * penalties: 팀 id → 패널티 점수 (몰수 · 기권 · 부전패 · 기타 기록) — 순위 비교에만, 승점은 안 바꿈
 * deductions: 팀 id → 최소 · 최대 경기 위반 승점 차감 (룰북 2-8, 위반 1경기당 1)
 */
export function computeStandings(teams: PlTeam[], matches: PlMatch[], penalties: Record<string, number> = {}, deductions: Record<string, number> = {}): PlTeamStanding[] {
  const counted = matches.filter((m) => REGULAR_STAGES.includes(m.stage) && isCounted(m.status) && m.winner)
  const rows = new Map<string, PlTeamStanding>(
    teams.map((t) => [
      t.id,
      { teamId: t.id, team: t.name, color: t.color, played: 0, wins: 0, losses: 0, setsWon: 0, setsLost: 0, points: 0, penalty: penalties[t.id] ?? 0, deduction: deductions[t.id] ?? 0, form: [], formGames: [] },
    ]),
  )

  for (const m of counted) {
    const a = rows.get(m.teamA.id)
    const b = rows.get(m.teamB.id)
    if (!a || !b) continue
    a.played++
    b.played++
    a.setsWon += m.scoreA
    a.setsLost += m.scoreB
    b.setsWon += m.scoreB
    b.setsLost += m.scoreA
    const [w, l] = m.winner === "A" ? [a, b] : [b, a]
    w.wins++
    w.points++
    l.losses++
    l.points--
    w.form.push("W")
    l.form.push("L")
    w.formGames!.push({ matchId: m.id, opponent: l.team, result: "W" })
    l.formGames!.push({ matchId: m.id, opponent: w.team, result: "L" })
  }
  for (const r of rows.values()) {
    r.points -= r.deduction
    r.form = r.form.slice(-5)
    r.formGames = r.formGames!.slice(-5)
  }

  const diff = (r: PlTeamStanding) => r.setsWon - r.setsLost
  const cmp = (x: PlTeamStanding, y: PlTeamStanding) => y.points - x.points || y.wins - x.wins || x.penalty - y.penalty || diff(y) - diff(x)
  const base = [...rows.values()].sort(cmp)

  // 승점 · 승리수 · 패널티 · 세트 득실이 모두 같은 팀끼리 승자승
  const result: PlTeamStanding[] = []
  for (let i = 0; i < base.length; ) {
    let j = i + 1
    while (j < base.length && cmp(base[i], base[j]) === 0) j++
    const group = base.slice(i, j)
    if (group.length > 1) {
      const ids = new Set(group.map((g) => g.teamId))
      const h2h = new Map(group.map((g) => [g.teamId, { pts: 0, diff: 0 }]))
      for (const m of counted) {
        if (!ids.has(m.teamA.id) || !ids.has(m.teamB.id)) continue
        const ha = h2h.get(m.teamA.id)!
        const hb = h2h.get(m.teamB.id)!
        ha.diff += m.scoreA - m.scoreB
        hb.diff += m.scoreB - m.scoreA
        // 승자승: 동률 팀끼리 경기의 승 − 패
        if (m.winner === "A") (ha.pts++, hb.pts--)
        else (hb.pts++, ha.pts--)
      }
      group.sort((x, y) => {
        const hx = h2h.get(x.teamId)!
        const hy = h2h.get(y.teamId)!
        return hy.pts - hx.pts || hy.diff - hx.diff || y.setsWon - x.setsWon || x.team.localeCompare(y.team, "ko")
      })
    }
    result.push(...group)
    i = j
  }
  return result
}

/**
 * 개인 순위 — 시즌 전체(정규 + 플레이오프) 종료 경기의 세트. 개인전 · 팀플 합산.
 * 실경기 = 결과가 난 세트 수(ACE · 플레이오프 포함), 출전인정 = 정규 라운드에서 ACE를 뺀 세트 수. 현재 선수단은 0경기여도 포함.
 */
export function computePlayerStats(teams: PlTeam[], matches: PlMatch[]): PlPlayerStat[] {
  const stats = new Map<string, PlPlayerStat>()
  // 소속팀: 현재 소속(leftOn = null) 우선, 없으면 가장 최근에 떠난 팀
  const teamOf = new Map<string, { team: PlTeam; leftOn: string | null }>()

  for (const t of teams) {
    for (const m of t.members) {
      const prev = teamOf.get(m.memberId)
      const newer = !prev || m.leftOn === null || (prev.leftOn !== null && m.leftOn > prev.leftOn)
      if (newer) teamOf.set(m.memberId, { team: t, leftOn: m.leftOn })
      if (!stats.has(m.memberId)) {
        stats.set(m.memberId, {
          memberId: m.memberId,
          name: m.name,
          race: m.race,
          tier: m.tier,
          teamName: null,
          teamColor: null,
          wins: 0,
          losses: 0,
          games: 0,
          recognized: 0,
          mvp: 0,
        })
      }
    }
  }

  for (const match of matches) {
    if (match.status !== "done") continue
    for (const set of match.sets) {
      if (!set.winner) continue
      const mvp = set.mvpId ? stats.get(set.mvpId) : undefined
      if (mvp) mvp.mvp++
      for (const [side, players] of [["A", set.playersA], ["B", set.playersB]] as const) {
        for (const p of players) {
          const s = stats.get(p.memberId)
          if (!s) continue // 선수단에 없는 선수(삭제 등)는 건너뜀
          s.games++
          // 출전인정: 정규 라운드(1R~3R)의 ACE 제외 세트만 — 플레이오프는 실경기에만 들어간다
          if (!set.isAce && REGULAR_STAGES.includes(match.stage)) s.recognized++
          if (set.winner === side) s.wins++
          else s.losses++
        }
      }
    }
  }

  const list = [...stats.values()]
  for (const s of list) {
    const t = teamOf.get(s.memberId)?.team
    s.teamName = t?.name ?? null
    s.teamColor = t?.color ?? null
  }
  // 기본 정렬: 승 → 승률 → 실경기 → 이름
  const rate = (s: PlPlayerStat) => (s.games ? s.wins / s.games : 0)
  return list.sort((a, b) => b.wins - a.wins || rate(b) - rate(a) || b.games - a.games || a.name.localeCompare(b.name, "ko"))
}

/** 선수 추가 목록: 활동 중인 클랜원 */
export async function fetchActiveMembers(): Promise<{ id: string; name: string }[]> {
  const { data, error } = await createServiceClient().from("members").select("id, name").eq("is_active", true).order("name", { ascending: true })
  if (error) throw new Error(`members 조회 실패: ${error.message}`)
  return (data ?? []) as { id: string; name: string }[]
}

/** 경기 하나 + 그 시즌 · 팀 (엔트리 제출 화면). revealAll로 읽으니 화면에 넘기기 전에 상대 쪽을 가릴 것 */
export async function fetchMatchContext(matchId: string): Promise<{ season: PlSeason; teams: PlTeam[]; match: PlMatch; matches: PlMatch[] } | null> {
  const supabase = createServiceClient()
  const { data: row } = await supabase.from("pl_matches").select("season_id").eq("id", matchId).maybeSingle()
  if (!row) return null
  const { data: s } = await supabase.from("pl_seasons").select("*").eq("id", row.season_id as string).maybeSingle()
  if (!s) return null
  const teams = await fetchTeams(s.id as string)
  const matches = await fetchMatches(s.id as string, teams, { revealAll: true })
  const match = matches.find((m) => m.id === matchId)
  return match ? { season: toSeason(s as SeasonRow), teams, match, matches } : null
}

/** 대문: 다가오는 경기(최대 limit개) · 팀 순위 · 팀 소개 (현재 시즌) */
export async function fetchHomePl(limit = 8): Promise<{ upcoming: UpcomingMatch[]; standings: TeamStanding[]; teams: TeamIntro[] }> {
  const empty = { upcoming: [], standings: [], teams: [] }
  const season = await fetchCurrentSeason()
  if (!season) return empty
  const teams = await fetchTeams(season.id)
  const matches = await fetchMatches(season.id, teams)
  const adj = await fetchStandingAdjust(season.id, teams, matches)
  const standings = computeStandings(teams, matches, adj.penalties, adj.deductions)
  const hasGames = standings.some((s) => s.played > 0)

  const now = Date.now() - 3 * 60 * 60 * 1000 // 진행 중일 수 있는 3시간 전 경기까지
  const upcoming = matches
    .filter((m) => m.scheduledAt && (m.status === "scheduled" || m.status === "live" || m.status === "postponed") && new Date(m.scheduledAt).getTime() >= now)
    .sort((a, b) => a.scheduledAt!.localeCompare(b.scheduledAt!))
    .slice(0, limit)
    .map((m) => ({
      id: m.id,
      date: seoulDate(new Date(m.scheduledAt!)),
      time: seoulTime(m.scheduledAt!),
      round: m.code,
      teamA: { name: m.teamA.name, color: m.teamA.color },
      teamB: { name: m.teamB.name, color: m.teamB.color },
    }))

  const intros: TeamIntro[] = teams.map((t) => {
    const active = t.members.filter((m) => !m.leftOn)
    const rank = standings.findIndex((s) => s.teamId === t.id)
    return {
      team: t.name,
      color: t.color,
      slogan: t.slogan ?? "",
      leader: active.find((m) => m.role === "captain")?.name ?? "-",
      vice: active.find((m) => m.role === "vice")?.name ?? "-",
      rank: hasGames && rank >= 0 ? rank + 1 : null,
      honor: `선수 ${active.length}명`,
    }
  })

  return { upcoming, standings: hasGames ? standings : [], teams: intros }
}

/** 엔트리 제출 기록 (그 팀 쪽만, 최신순) */
export async function fetchEntryLogs(matchId: string, side: PlSide, limit = 10): Promise<{ at: string; name: string; action: string }[]> {
  const { data, error } = await createServiceClient()
    .from("pl_entry_logs")
    .select("actor_name, action, created_at")
    .eq("match_id", matchId)
    .eq("side", side)
    .order("created_at", { ascending: false })
    .limit(limit)
  if (error) return []
  return (data ?? []).map((r) => ({ at: r.created_at as string, name: r.actor_name as string, action: r.action as string }))
}

/**
 * 지난 경기 엔트리 불러오기: 이 경기보다 앞선(일정순) 같은 팀 경기 중 가장 최근에 그 팀 선수가 들어간 경기의 세트별 선수.
 * matches는 revealAll로 읽은 목록이어야 한다.
 */
export function findLastEntry(
  matches: PlMatch[],
  teamId: string,
  beforeMatchId: string,
): { code: string; sets: Record<number, { memberId: string; race: PlRace | null }[]> } | null {
  const idx = matches.findIndex((m) => m.id === beforeMatchId)
  for (let i = idx - 1; i >= 0; i--) {
    const m = matches[i]
    const side: PlSide | null = m.teamA.id === teamId ? "A" : m.teamB.id === teamId ? "B" : null
    if (!side) continue
    const sets: Record<number, { memberId: string; race: PlRace | null }[]> = {}
    for (const s of m.sets) {
      if (s.isAce) continue
      const list = side === "A" ? s.playersA : s.playersB
      if (list.length) sets[s.setNo] = list.map((p) => ({ memberId: p.memberId, race: p.race }))
    }
    if (Object.keys(sets).length) return { code: m.code, sets }
  }
  return null
}

/**
 * 경기별 방송 BJ (docs/sql/007_pl_broadcast_bjs.sql). 테이블이 아직 없으면(SQL 실행 전) 빈 값 — 화면은 그대로 동작.
 * 반환: 경기 id → BJ 이름 목록(입력 순서)
 */
export async function fetchMatchBjs(matchIds: string[]): Promise<{ byMatch: Record<string, string[]>; ready: boolean }> {
  if (!matchIds.length) return { byMatch: {}, ready: true }
  const { data, error } = await createServiceClient()
    .from("pl_match_bjs")
    .select("match_id, name, sort_order")
    .in("match_id", matchIds)
    .order("sort_order", { ascending: true })
  if (error) return { byMatch: {}, ready: false }
  const byMatch: Record<string, string[]> = {}
  for (const r of data ?? []) (byMatch[r.match_id as string] ??= []).push(r.name as string)
  return { byMatch, ready: true }
}

/**
 * 경기 방송 BJ 이름 → SOOP 방송국 주소. 경기 BJ는 이름으로만 저장돼서(pl_match_bjs)
 * 관리자 설정 › BJ 관리(clan_bjs)의 같은 이름으로 찾는다. 등록 안 된 이름은 빠짐 → 화면에서 링크 없이 글자만.
 */
export async function fetchBjStationUrls(): Promise<Record<string, string>> {
  const { data, error } = await createServiceClient().from("clan_bjs").select("name, soop_id")
  if (error) return {}
  const urls: Record<string, string> = {}
  for (const r of data ?? []) if (r.soop_id) urls[(r.name as string).trim()] ??= soopStationUrl(r.soop_id as string)
  return urls
}

/** 방송 BJ 입력 목록: 관리자 설정 › BJ 관리에 등록된 클랜 BJ 이름 */
export async function fetchClanBjNames(): Promise<string[]> {
  const { data, error } = await createServiceClient().from("clan_bjs").select("name").order("sort_order", { ascending: true })
  if (error) return []
  return (data ?? []).map((r) => r.name as string)
}

/* ---------------- 패널티 · 최소/최대 경기 (docs/sql/011_pl_penalties.sql) ---------------- */

/** 시즌 패널티 · 경고 기록 (테이블이 없으면 ready: false) */
export async function fetchPenalties(seasonId: string, matches: PlMatch[] = []): Promise<{ ready: boolean; list: PlPenalty[] }> {
  const { data, error } = await createServiceClient()
    .from("pl_penalties")
    .select("id, team_id, member_id, match_id, kind, points, note, created_by, created_at, members(name)")
    .eq("season_id", seasonId)
    .order("created_at", { ascending: false })
  if (error) return { ready: false, list: [] }
  const codeOf = new Map(matches.map((m) => [m.id, m.code]))
  return {
    ready: true,
    list: (data ?? []).map((r) => ({
      id: r.id as string,
      teamId: r.team_id as string,
      memberId: (r.member_id as string | null) ?? null,
      memberName: ((r.members as unknown as { name: string } | null)?.name as string | undefined) ?? null,
      matchId: (r.match_id as string | null) ?? null,
      matchCode: r.match_id ? (codeOf.get(r.match_id as string) ?? null) : null,
      kind: r.kind as PenaltyKind,
      points: r.points as number,
      note: (r.note as string | null) ?? null,
      createdBy: r.created_by as string,
      createdAt: r.created_at as string,
    })),
  }
}

/** 정규 라운드 경기가 모두 끝났는지 (종료 · 몰수 · 취소). 경기가 하나도 없으면 false */
export function regularSeasonDone(matches: PlMatch[]): boolean {
  const reg = matches.filter((m) => REGULAR_STAGES.includes(m.stage))
  return reg.length > 0 && reg.every((m) => isCounted(m.status) || m.status === "canceled")
}

/**
 * 선수 출전 수 점검 (2-8): 현재 선수단, 정규 라운드 ACE 제외 세트(출전인정) 기준.
 * 기본 4~13, 추가 드래프트 2~8. 정규 라운드가 끝나야 위반을 계산(위반 1경기당 승점 -1, 패널티 아님).
 */
export function computePlayerLoads(teams: PlTeam[], matches: PlMatch[]): { done: boolean; loads: PlPlayerLoad[] } {
  const done = regularSeasonDone(matches)
  const games = new Map<string, number>()
  for (const s of computePlayerStats(teams, matches)) games.set(s.memberId, s.recognized)
  const loads: PlPlayerLoad[] = []
  for (const t of teams) {
    for (const m of t.members) {
      if (m.leftOn) continue
      const lim = m.isExtra ? GAME_LIMITS.extra : GAME_LIMITS.normal
      const n = games.get(m.memberId) ?? 0
      const short = done ? Math.max(0, lim.min - n) : 0
      const over = done ? Math.max(0, n - lim.max) : 0
      loads.push({ memberId: m.memberId, name: m.name, teamId: t.id, isExtra: m.isExtra, games: n, min: lim.min, max: lim.max, short, over, deduct: (short + over) * LOAD_DEDUCT_PER_GAME })
    }
  }
  return { done, loads }
}

/** 팀별 패널티 합계 = 패널티 · 경고 기록의 점수만 (순위 3번째 기준, 승점은 안 바꿈) */
export function penaltyTotals(penalties: PlPenalty[]): Record<string, number> {
  const out: Record<string, number> = {}
  for (const p of penalties) out[p.teamId] = (out[p.teamId] ?? 0) + p.points
  return out
}

/** 팀별 승점 차감 = 최소 · 최대 경기 위반 (위반 1경기당 1, 정규 라운드가 끝났을 때만) */
export function loadDeductions(loads: PlPlayerLoad[]): Record<string, number> {
  const out: Record<string, number> = {}
  for (const l of loads) if (l.deduct) out[l.teamId] = (out[l.teamId] ?? 0) + l.deduct
  return out
}

/** 순위 화면용: 패널티 합계 + 승점 차감을 한 번에 */
export async function fetchStandingAdjust(seasonId: string, teams: PlTeam[], matches: PlMatch[]): Promise<{ penalties: Record<string, number>; deductions: Record<string, number> }> {
  const { list } = await fetchPenalties(seasonId, matches)
  return { penalties: penaltyTotals(list), deductions: loadDeductions(computePlayerLoads(teams, matches).loads) }
}
