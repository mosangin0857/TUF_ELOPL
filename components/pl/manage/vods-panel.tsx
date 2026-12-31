"use client"

import { useMemo, useState } from "react"
import { ExternalLink, Play, RefreshCw } from "lucide-react"
import { hideMatchVodAction, resetMatchVodAction, resyncVodsAction, setMatchVodAction } from "@/app/pl/actions"
import { Empty } from "@/components/ui/empty"
import { shortWhen } from "@/lib/pl/format"
import { type MatchVod, type VodEntry, VOD_CHANNEL_URL, VOD_SQL_NOTICE, youtubeWatchUrl } from "@/lib/pl/vod"
import type { PlMatch } from "@/lib/types"
import { cn } from "@/lib/utils"
import { ErrorLine, NoticeLine, usePlAction } from "./use-pl-action"

type Filter = "all" | "missing"

/**
 * PL 관리 › 다시보기: 경기마다 유튜브 다시보기 링크 (docs/sql/017_pl_match_vods.sql).
 * 클랜 채널 제목의 날짜 · 팀 이름으로 자동 연결되고, 여기서 바꾸면 자동 연결이 덮어쓰지 않음.
 */
export function VodsPanel({
  seasonId,
  matches,
  vods,
  now,
}: {
  seasonId: string
  matches: PlMatch[]
  vods: { ready: boolean; byMatch: Record<string, MatchVod>; candidates: Record<string, VodEntry[]> }
  now: number
}) {
  const { busy, error, notice, run } = usePlAction()
  const [filter, setFilter] = useState<Filter>("all")
  const [editing, setEditing] = useState<string | null>(null)

  // 경기 시작 시각이 지났거나 이미 링크가 있는 경기, 최근 경기부터 (취소 경기 제외)
  const rows = useMemo(
    () =>
      matches
        .filter((m) => m.status !== "canceled" && ((m.scheduledAt && new Date(m.scheduledAt).getTime() <= now) || vods.byMatch[m.id]))
        .sort((a, b) => (b.scheduledAt ?? "").localeCompare(a.scheduledAt ?? "")),
    [matches, vods.byMatch, now],
  )
  const linked = rows.filter((m) => vods.byMatch[m.id]?.videoId).length
  const shown = filter === "missing" ? rows.filter((m) => !vods.byMatch[m.id]?.videoId) : rows

  return (
    <section className="panel">
      <div className="panel-head">
        <div>
          <div className="eyebrow">REPLAY</div>
          <h2>경기 다시보기</h2>
        </div>
        <span className="note">
          클랜 유튜브 채널 제목의 날짜 · 팀 이름으로 자동 연결 (10분마다 · 최신 15개). 여기서 바꾼 경기는 자동 연결이 덮어쓰지 않아요.
        </span>
      </div>

      {!vods.ready ? (
        <Empty>{VOD_SQL_NOTICE}</Empty>
      ) : (
        <>
          <div className="vod-bar">
            <div className="seg" role="tablist" aria-label="다시보기 목록">
              <button type="button" role="tab" aria-selected={filter === "all"} className={cn(filter === "all" && "on")} onClick={() => setFilter("all")}>
                지난 경기 {rows.length}
              </button>
              <button type="button" role="tab" aria-selected={filter === "missing"} className={cn(filter === "missing" && "on")} onClick={() => setFilter("missing")}>
                다시보기 없음 {rows.length - linked}
              </button>
            </div>
            <span className="vod-bar-r">
              <a className="mini-btn" href={VOD_CHANNEL_URL} target="_blank" rel="noopener noreferrer">
                <ExternalLink size={13} aria-hidden /> 채널 열기
              </a>
              <button type="button" className="mini-btn" disabled={busy} onClick={() => run(() => resyncVodsAction(seasonId))}>
                <RefreshCw size={13} aria-hidden /> 지금 다시 찾기
              </button>
            </span>
          </div>
          <ErrorLine error={error} />
          <NoticeLine notice={notice} />

          {shown.length === 0 ? (
            <Empty>{filter === "missing" ? "다시보기가 없는 지난 경기가 없어요." : "아직 지난 경기가 없어요."}</Empty>
          ) : (
            <ul className="vod-list">
              {shown.map((m) => (
                <VodRow
                  key={m.id}
                  m={m}
                  vod={vods.byMatch[m.id]}
                  candidates={vods.candidates[m.id] ?? []}
                  open={editing === m.id}
                  onToggle={() => setEditing((e) => (e === m.id ? null : m.id))}
                  busy={busy}
                  run={run}
                />
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  )
}

function VodRow({
  m,
  vod,
  candidates,
  open,
  onToggle,
  busy,
  run,
}: {
  m: PlMatch
  vod: MatchVod | undefined
  candidates: VodEntry[]
  open: boolean
  onToggle: () => void
  busy: boolean
  run: ReturnType<typeof usePlAction>["run"]
}) {
  const [url, setUrl] = useState("")
  const state = !vod ? "none" : vod.videoId ? vod.source : "hidden"
  const STATE_LABEL = { none: "아직 없음", auto: "자동", manual: "직접", hidden: "없음으로 둠" } as const

  return (
    <li className={cn("vod-row", open && "is-open")}>
      <div className="vod-main">
        <span className="vod-match">
          <b className="num">{m.code}</b>
          <span className="text-ink-2">{shortWhen(m.scheduledAt)}</span>
          <span className="vod-teams">
            {m.teamA.name} vs {m.teamB.name}
          </span>
        </span>
        <span className="vod-link">
          <span className={cn("vod-state", `is-${state}`)}>{STATE_LABEL[state]}</span>
          {vod?.videoId && (
            <a href={youtubeWatchUrl(vod.videoId)} target="_blank" rel="noopener noreferrer" title="유튜브에서 열기">
              <Play size={11} aria-hidden /> {vod.title || vod.videoId}
            </a>
          )}
        </span>
        <button type="button" className="mini-btn" onClick={onToggle} aria-expanded={open}>
          {open ? "닫기" : "바꾸기"}
        </button>
      </div>

      {open && (
        <div className="vod-edit">
          {candidates.length > 0 && (
            <div className="vod-cands">
              <span className="vod-label">채널에서 찾은 영상</span>
              {candidates.map((c) => (
                <div key={c.videoId} className="vod-cand">
                  <a href={youtubeWatchUrl(c.videoId)} target="_blank" rel="noopener noreferrer">
                    {c.title}
                  </a>
                  <span className="text-ink-2">{shortWhen(c.published)} 올림</span>
                  <button
                    type="button"
                    className="mini-btn"
                    disabled={busy || vod?.videoId === c.videoId}
                    onClick={() => run(() => setMatchVodAction(m.id, c.videoId, c.title), onToggle)}
                  >
                    {vod?.videoId === c.videoId ? "연결됨" : "이 영상으로"}
                  </button>
                </div>
              ))}
            </div>
          )}
          <form
            className="vod-url"
            onSubmit={(e) => {
              e.preventDefault()
              run(() => setMatchVodAction(m.id, url), () => {
                setUrl("")
                onToggle()
              })
            }}
          >
            <input
              className="field"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="유튜브 주소 붙여넣기 (https://www.youtube.com/watch?v=… · https://youtu.be/…)"
              aria-label={`${m.code} 다시보기 유튜브 주소`}
            />
            <button type="submit" className="mini-btn" disabled={busy || !url.trim()}>
              연결
            </button>
          </form>
          <div className="vod-edit-actions">
            {state !== "hidden" && (
              <button type="button" className="mini-btn danger" disabled={busy} onClick={() => run(() => hideMatchVodAction(m.id), onToggle)}>
                다시보기 없음으로
              </button>
            )}
            {vod && vod.source === "manual" && (
              <button type="button" className="mini-btn" disabled={busy} onClick={() => run(() => resetMatchVodAction(m.id), onToggle)}>
                자동 연결로 되돌리기
              </button>
            )}
          </div>
        </div>
      )}
    </li>
  )
}
