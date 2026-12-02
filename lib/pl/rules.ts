/**
 * 프로리그(TFPL) 규칙 — 서버 · 화면 공통 (docs/sql/005_pl_league.sql)
 *   정규 1R · 2R · 3R: 7세트 4선승 (개인전 4 · 팀플 1 · 홈지정 1 · ACE, 1~6세트 모두 진행, 7세트 ACE는 3:3일 때만)
 *   플레이오프 · 결승: 7세트 4선승 (개인전 4 · 팀플 2 · ACE, 지정 세트 없음) — 룰북 2-2 · 2-3 (2026-10-12 운영진 확정, 이전 9세트 5선승 폐지)
 *   ACE 결정전 티어는 경기 당일 핀볼 추첨 → 관리자가 결과 입력에서 넣는다 (그 티어와 아래 티어 출전 가능, 룰북 2-6)
 *   경기 코드: 1R-1M … 2R-19M … / PO-1M … / PO-FINAL (매치 번호는 정규 라운드끼리 이어짐)
 */

export type PlStage = "R1" | "R2" | "R3" | "PO" | "FINAL"
export type PlMatchStatus = "scheduled" | "live" | "done" | "postponed" | "canceled" | "forfeit"
export type PlSetFormat = "1v1" | "2v2" | "3v3" | "4v4"
export type PlTeamRole = "captain" | "vice" | "player"
export type PlSide = "A" | "B"
export type PlRace = "T" | "P" | "Z" | "R"

export const STAGES: PlStage[] = ["R1", "R2", "R3", "PO", "FINAL"]
export const REGULAR_STAGES: PlStage[] = ["R1", "R2", "R3"]

export const STAGE_LABEL: Record<PlStage, string> = {
  R1: "1라운드",
  R2: "2라운드",
  R3: "3라운드",
  PO: "플레이오프",
  FINAL: "결승",
}

export const STATUS_LABEL: Record<PlMatchStatus, string> = {
  scheduled: "예정",
  live: "진행 중",
  done: "종료",
  postponed: "연기",
  canceled: "취소",
  forfeit: "몰수",
}

export const FORMAT_LABEL: Record<PlSetFormat, string> = { "1v1": "개인전", "2v2": "2:2", "3v3": "3:3", "4v4": "4:4" }
export const FORMAT_SIZE: Record<PlSetFormat, number> = { "1v1": 1, "2v2": 2, "3v3": 3, "4v4": 4 }

export const ROLE_LABEL: Record<PlTeamRole, string> = { captain: "팀장", vice: "부팀장", player: "선수" }

export function isPlayoff(stage: PlStage) {
  return stage === "PO" || stage === "FINAL"
}

/** 세트 수 (마지막 세트가 ACE) — 정규 · 플레이오프 모두 7 */
export function setCount(_stage: PlStage) {
  return 7
}

/** 이기는 데 필요한 세트 수 — 정규 · 플레이오프 모두 4 */
export function winTarget(_stage: PlStage) {
  return 4
}

/** 경기 코드: R1 + 18 → "1R-18M", PO + 1 → "PO-1M", FINAL → "PO-FINAL" */
export function matchCode(stage: PlStage, matchNo: number | null) {
  if (stage === "FINAL") return "PO-FINAL"
  if (stage === "PO") return `PO-${matchNo ?? "?"}M`
  return `${stage.slice(1)}R-${matchNo ?? "?"}M`
}

/** 세트 결과로 스코어 · 승자 계산 (몰수는 목표 세트 수 : 0) */
export function matchScore(
  stage: PlStage,
  status: PlMatchStatus,
  forfeitWinner: PlSide | null,
  winners: (PlSide | null)[],
): { a: number; b: number; winner: PlSide | null } {
  if (status === "forfeit" && forfeitWinner) {
    const t = winTarget(stage)
    return forfeitWinner === "A" ? { a: t, b: 0, winner: "A" } : { a: 0, b: t, winner: "B" }
  }
  const a = winners.filter((w) => w === "A").length
  const b = winners.filter((w) => w === "B").length
  const winner = status === "done" && a !== b ? (a > b ? "A" : "B") : null
  return { a, b, winner }
}

/** 순위 · 기록에 들어가는 경기 */
export function isCounted(status: PlMatchStatus) {
  return status === "done" || status === "forfeit"
}

/* ---------- 엔트리 (docs/sql/006_pl_entry_rules.sql) ---------- */

/** A팀(왼쪽) = 홈, B팀(오른쪽) = 원정 */
export type PlPickBy = "home" | "away"
export const PICK_LABEL: Record<PlPickBy, string> = { home: "홈 지정", away: "어웨이 지정" }
export const pickSide = (pickBy: PlPickBy): PlSide => (pickBy === "home" ? "A" : "B")
export const SIDE_LABEL: Record<PlSide, string> = { A: "홈", B: "원정" }

/**
 * 지정 세트(홈 지정 · 어웨이 지정)에서 지정 팀이 고르는 것 — 2026 시즌 공지
 *   지정 티어 개인전: 1~4티어 중 하나 (맵은 관리자가 정한 solo_map)
 *   생컨: 2:2 · 폴리포이드 고정, 티어합(두 선수 티어 합의 최솟값)도 지정 팀이 정함 — docs/sql/009_pl_set_tier_sum.sql
 */
export type PickChoice = { kind: "tier"; tier: 1 | 2 | 3 | 4 } | { kind: "saengcon"; tierSum: number }
export const SAENGCON_LABEL = "생컨"
export const SAENGCON_FORMAT: PlSetFormat = "2v2"
export const SAENGCON_MAP = "폴리포이드"
/**
 * 티어합 (룰북 2-4): 출전 선수 티어 합이 정한 값 '이상'이어야 한다. 고를 수 있는 범위는 생컨 · 2:2 3~7, 3:3 6~9.
 * TIER_SUMS = 생컨에서 고를 수 있는 값
 */
export const TIER_SUM_RANGE = { saengcon: [3, 7], "2v2": [3, 7], "3v3": [6, 9] } as const
export const TIER_SUMS = [3, 4, 5, 6, 7] as const
/** 홈 지정을 홈 지정 마감까지 고르지 않으면: 생컨 · 티어합 5 (룰북 2-5) */
export const AUTO_PICK_SUM = 5

/**
 * 세트 종류 — 경기 등록 화면 · 엑셀 양식 공통 (docs/sql/PENDING.md)
 *   1티어~4티어 = 그 티어 선수만 나가는 개인전 / 개인전 = 티어 제한 없는 개인전 / 팀플2~4 = 2:2~4:4
 *   홈지정(정규 라운드만) = 홈 팀이 지정 티어 개인전 또는 생컨을 고르는 세트 (PickChoice). 어웨이지정은 더 이상 쓰지 않음 (플레이오프 지정 세트 없음)
 */
export type SetKind = "t1" | "t2" | "t3" | "t4" | "solo" | "2v2" | "3v3" | "4v4" | "home" | "away"
export const SET_KIND_LABEL: Record<SetKind, string> = {
  t1: "1티어",
  t2: "2티어",
  t3: "3티어",
  t4: "4티어",
  solo: "개인전 (티어 없음)",
  "2v2": "팀플2 (2:2)",
  "3v3": "팀플3 (3:3)",
  "4v4": "팀플4 (4:4)",
  home: "홈지정",
  away: "어웨이지정",
}

export function toSetKind(format: PlSetFormat, tier: number | null, pickBy: PlPickBy | null): SetKind {
  if (pickBy) return pickBy
  if (format !== "1v1") return format
  return tier ? (`t${tier}` as SetKind) : "solo"
}

export function fromSetKind(kind: SetKind): { format: PlSetFormat; tier: 1 | 2 | 3 | 4 | null; pickBy: PlPickBy | null } {
  if (kind === "home" || kind === "away") return { format: "1v1", tier: null, pickBy: kind }
  if (kind === "2v2" || kind === "3v3" || kind === "4v4") return { format: kind, tier: null, pickBy: null }
  if (kind === "solo") return { format: "1v1", tier: null, pickBy: null }
  return { format: "1v1", tier: Number(kind.slice(1)) as 1 | 2 | 3 | 4, pickBy: null }
}

/** 세트 표시: 티어가 있으면 '1티어', 생컨이면 '생컨 · 티어합 5↑', 아니면 형식 (개인전 · 2:2 …) */
export function setKindLabel(format: PlSetFormat, tier: number | null | undefined, tierSum?: number | null): string {
  if (tier) return `${tier}티어`
  if (tierSum) return `${SAENGCON_LABEL} · 티어합 ${tierSum}↑`
  return FORMAT_LABEL[format]
}

/** 생컨 출전 선수 티어 합이 정한 티어합 이상인지 (선수가 다 안 찼으면 true) */
export function tierSumOk(tierSum: number | null | undefined, tiers: number[], size: number): boolean {
  if (!tierSum || tiers.length < size) return true
  return tiers.reduce((a, b) => a + b, 0) >= tierSum
}

/** Supabase 에러가 '그 컬럼 없음'인지 (새 SQL 실행 전) */
export function isMissingColumn(error: { message?: string; code?: string } | null | undefined, column: string): boolean {
  return !!error && (error.message ?? "").includes(column) && (error.code === "42703" || error.code === "PGRST204" || /does not exist|could not find/i.test(error.message ?? ""))
}

/** 미정 팀(플레이오프 '리그 4위' 등): 팀 대신 표시 이름만 둔 쪽 — docs/sql/010_pl_match_tbd_teams.sql */
export const TBD_TEAM_COLOR = "#8b857a"
export const TBD_SQL_NOTICE = "미정 팀은 docs/sql/010_pl_match_tbd_teams.sql을 Supabase에서 실행한 뒤 쓸 수 있어요."

/** Supabase 에러가 'pl_sets.tier_sum 컬럼 없음'인지 (docs/sql/009_pl_set_tier_sum.sql 실행 전) */
export function isMissingTierSumColumn(error: { message?: string; code?: string } | null | undefined): boolean {
  return !!error && /tier_sum/.test(error.message ?? "") && (error.code === "42703" || error.code === "PGRST204" || /does not exist|could not find/i.test(error.message ?? ""))
}

/** Supabase 에러가 'pl_sets.tier 컬럼 없음'인지 (docs/sql/008_pl_set_tier.sql 실행 전) */
export function isMissingTierColumn(error: { message?: string; code?: string } | null | undefined): boolean {
  return !!error && /tier/.test(error.message ?? "") && (error.code === "42703" || error.code === "PGRST204" || /does not exist|could not find/i.test(error.message ?? ""))
}

/** pl_entry_logs의 action이 팀장 · 부팀장의 엔트리 저장인지 (빈 엔트리 · 지정 세트 선택 · 자동 확정 제외) */
export function isEntrySubmitLog(action: string): boolean {
  return action.endsWith("저장") && !action.startsWith("빈 엔트리")
}

/** 엔트리 마감 = 공개 2시간 전 */
export const ENTRY_DEADLINE_HOURS = 2
/** 홈 지정 마감 = 엔트리 마감 2시간 전 (공개 19시면 15시). 그 전까지는 홈 팀이 다시 고를 수 있다 */
export const PICK_DEADLINE_HOURS = 2

export function pickDeadline(entryRevealAt: string | null): string | null {
  const d = entryDeadline(entryRevealAt)
  return d ? new Date(new Date(d).getTime() - PICK_DEADLINE_HOURS * 60 * 60 * 1000).toISOString() : null
}

/** 지정 팀이 아직 홈 지정을 고르거나 바꿀 수 있는지 */
export function pickOpen(status: PlMatchStatus, entryRevealAt: string | null, now = Date.now()): boolean {
  if (status !== "scheduled" && status !== "postponed") return false
  const d = pickDeadline(entryRevealAt)
  return d === null || now < new Date(d).getTime()
}

/** N티어 세트에는 그 티어와 아래 티어(숫자가 큰 쪽)가 나갈 수 있다 — 1티어 세트는 1~4티어, 4티어 세트는 4티어만 */
export function tierEligible(memberTier: number, setTier: number | null | undefined): boolean {
  return !setTier || memberTier >= setTier
}

export function entryDeadline(entryRevealAt: string | null): string | null {
  if (!entryRevealAt) return null
  return new Date(new Date(entryRevealAt).getTime() - ENTRY_DEADLINE_HOURS * 60 * 60 * 1000).toISOString()
}

/** 팀장 · 부팀장이 아직 제출 · 수정 · 형식 선택을 할 수 있는지 (공개 시각 미정이면 경기 전까지 가능) */
export function entryOpen(status: PlMatchStatus, entryRevealAt: string | null, now = Date.now()): boolean {
  if (status !== "scheduled" && status !== "postponed") return false
  const deadline = entryDeadline(entryRevealAt)
  return deadline === null || now < new Date(deadline).getTime()
}

/* ---------------- 패널티 · 최소/최대 경기 (룰북 1-7 · 2-8 · 5장, docs/sql/011_pl_penalties.sql) ---------------- */

export type PenaltyKind = "forfeit" | "withdraw" | "noshow" | "warning" | "other"
export const PENALTY_KINDS: PenaltyKind[] = ["forfeit", "withdraw", "noshow", "warning", "other"]
export const PENALTY_LABEL: Record<PenaltyKind, string> = { forfeit: "몰수패", withdraw: "기권", noshow: "부전패", warning: "경고", other: "기타" }
/** 종류별 기본 점수: 몰수 · 기권 · 부전패 1점, 경고 0점(2회면 은퇴), 기타는 관리자가 */
export const PENALTY_DEFAULT_POINTS: Record<PenaltyKind, number> = { forfeit: 1, withdraw: 1, noshow: 1, warning: 0, other: 1 }
/** 경고 몇 회면 TFPL 은퇴 (1-7) */
export const WARNING_LIMIT = 2

/** 정규 시즌 출전 경기 수 제한 (ACE 제외, 2-8) */
export const GAME_LIMITS = { normal: { min: 4, max: 13 }, extra: { min: 2, max: 8 } } as const
/** 최소 · 최대 경기 위반 1경기당 승점(승 − 패) 차감 — 룰북 2-8 '1경기당 승패 -1점' (2026-12-03, 패널티 점수 아님) */
export const LOAD_DEDUCT_PER_GAME = 1

/**
 * 일정 화면을 처음 열 때 보여 줄 단계 (날짜 기준): 진행 중인 경기 → 지금 시각 이후 가장 가까운 경기 → 없으면 마지막 경기.
 * 결과 입력이 늦어도 경기 시각이 지나면 다음 경기 단계로 넘어간다.
 */
export function currentStage(matches: { stage: PlStage; status: PlMatchStatus; scheduledAt: string | null }[], now: number): PlStage | null {
  const live = matches.find((m) => m.status === "live")
  if (live) return live.stage
  const next = matches
    .filter((m) => m.status !== "canceled" && m.scheduledAt && new Date(m.scheduledAt).getTime() > now)
    .sort((a, b) => a.scheduledAt!.localeCompare(b.scheduledAt!))[0]
  if (next) return next.stage
  return matches.length ? matches[matches.length - 1].stage : null
}

/** 팀 승점 = 승 − 패 (룰북 6-1 '득실차'). 표시는 부호까지: +3 · 0 · -1 */
export function signedPoints(n: number): string {
  return n > 0 ? `+${n}` : String(n)
}
