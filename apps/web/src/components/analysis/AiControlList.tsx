'use client';

import * as React from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { AlertCircle, CheckCircle2, ChevronRight, FileText, Loader2, RotateCcw, ShieldCheck } from 'lucide-react';
import type { AiControlItem } from '@lms/shared';
import { Link } from '@/i18n/routing';
import { Button } from '@/components/ui/button';
import { ApiError } from '@/lib/api/client';
import { useAiControl, useStartProtocol, useStartQuality } from '@/lib/api/lesson-analysis';
import { QualityBadge } from '@/components/analysis/LessonQuality';
import { cn } from '@/lib/utils';

type Filter = 'all' | 'waiting' | 'failed' | 'passed';

const isRunning = (i: AiControlItem) =>
  i.analysis?.status === 'queued' || i.analysis?.status === 'processing';
const hasProtocol = (i: AiControlItem) => i.analysis?.status === 'done' && !!i.analysis.report?.protocol;
const verdict = (i: AiControlItem) => i.analysis?.report?.quality?.verdict ?? null;

/** Desktop grid: lesson | protocol | quality | open. */
const GRID = 'md:grid md:grid-cols-[minmax(0,1fr)_13rem_13rem_2.5rem] md:items-center md:gap-4';

/** Thin progress bar; without `value` an indeterminate stripe runs. */
function Bar({ label, value }: { label: string; value?: number }) {
  return (
    <div className="w-full space-y-1">
      <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
        <span className="inline-flex min-w-0 items-center gap-1 truncate">
          <Loader2 className="h-3 w-3 shrink-0 animate-spin" aria-hidden />
          <span className="truncate">{label}</span>
        </span>
        {value != null ? <span className="tabular-nums">{Math.round(value)}%</span> : null}
      </div>
      <div
        className="relative h-1.5 overflow-hidden rounded-full bg-muted"
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={value != null ? Math.round(value) : undefined}
      >
        {value != null ? (
          <div className="h-full rounded-full bg-primary transition-all duration-700" style={{ width: `${Math.max(4, value)}%` }} />
        ) : (
          <div className="absolute inset-y-0 w-1/3 animate-[ai-progress_1.4s_ease-in-out_infinite] rounded-full bg-primary" />
        )}
      </div>
    </div>
  );
}

function startError(err: unknown, t: (k: string) => string): string {
  if (err instanceof ApiError) {
    if (err.status === 429) return /ai_budget/.test(err.message) ? t('budget') : t('tooMany');
    if (err.status === 404) return t('noRecording');
  }
  return t('error');
}

/** Small label shown on phones above each cell. */
function CellLabel({ children }: { children: React.ReactNode }) {
  return <p className="mb-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground md:hidden">{children}</p>;
}

/**
 * The two agent cells of one recorded lesson — protocol (agent 1) and
 * «Норма контроля» (agent 2) — with their buttons, progress bars and errors.
 * Shared by the «ИИ-контроль» table and the recordings page.
 */
function useAgentCells(item: AiControlItem) {
  const t = useTranslations('analysis.quality.page');
  const ta = useTranslations('analysis');
  const locale = useLocale();
  const protocol = useStartProtocol();
  const quality = useStartQuality();
  const a = item.analysis;
  const q = a?.report?.quality;
  const ready = hasProtocol(item);
  const href = item.lessonId && a ? `/teacher/lessons/${item.lessonId}/reports/${item.sessionId}` : null;
  const err = protocol.error ?? quality.error;
  const failReason = a?.status === 'failed' && a.error && ta.has(`errors.${a.error}`) ? ta(`errors.${a.error}`) : null;

  // ── protocol cell ──
  let protocolCell: React.ReactNode;
  if (isRunning(item)) {
    protocolCell = <Bar label={ta(`stage.${a!.stage}`)} value={a!.progress} />;
  } else if (ready) {
    protocolCell = (
      <span className="inline-flex items-center gap-1.5 text-sm text-emerald-700 dark:text-emerald-400">
        <CheckCircle2 className="h-4 w-4" aria-hidden />
        {t('ready')}
      </span>
    );
  } else if (a?.status === 'failed') {
    protocolCell = (
      <div className="flex items-center gap-2">
        <span className="inline-flex items-center gap-1 text-sm text-red-600" title={failReason ?? undefined}>
          <AlertCircle className="h-4 w-4" aria-hidden />
          {t('errorShort')}
        </span>
        {item.hasRecording ? (
          <Button size="sm" variant="outline" className="h-7 px-2 text-xs" disabled={protocol.isPending}
            onClick={() => protocol.mutate({ sessionId: item.sessionId, locale })}>
            <RotateCcw className="mr-1 h-3.5 w-3.5" aria-hidden />
            {t('retry')}
          </Button>
        ) : null}
      </div>
    );
  } else if (item.hasRecording) {
    protocolCell = (
      <Button size="sm" className="h-8" disabled={protocol.isPending}
        onClick={() => protocol.mutate({ sessionId: item.sessionId, locale })}>
        {protocol.isPending ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden /> : <FileText className="mr-1.5 h-4 w-4" aria-hidden />}
        {t('generateShort')}
      </Button>
    );
  } else {
    protocolCell = <span className="text-sm text-muted-foreground">{t('noRec')}</span>;
  }

  // ── quality cell ──
  let qualityCell: React.ReactNode;
  if (item.qualityRunning) {
    qualityCell = <Bar label={t('evaluating')} />;
  } else if (q) {
    qualityCell = (
      <div className="flex items-center gap-1.5">
        <QualityBadge quality={q} />
        <Button size="icon" variant="ghost" className="h-7 w-7" title={t('reevaluate')} aria-label={t('reevaluate')}
          disabled={quality.isPending} onClick={() => quality.mutate(item.sessionId)}>
          <RotateCcw className="h-3.5 w-3.5" aria-hidden />
        </Button>
      </div>
    );
  } else if (ready) {
    qualityCell = (
      <Button size="sm" variant="outline" className="h-8" disabled={quality.isPending}
        onClick={() => quality.mutate(item.sessionId)}>
        {quality.isPending ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden /> : <ShieldCheck className="mr-1.5 h-4 w-4" aria-hidden />}
        {t('evaluateShort')}
      </Button>
    );
  } else {
    qualityCell = <span className="text-sm text-muted-foreground">{isRunning(item) ? t('waitProtocol') : '—'}</span>;
  }

  const notes = (
    <>
      {err ? <p className="mt-2 text-xs text-red-600">{startError(err, t)}</p> : null}
      {!err && failReason ? <p className="mt-2 text-xs text-muted-foreground">{failReason}</p> : null}
    </>
  );
  return { protocolCell, qualityCell, notes, href: href && ready ? href : null };
}

/**
 * Agent buttons + progress for one session, for the recordings page. Renders
 * nothing while the recording is still being made (no row in the overview).
 */
export function AiAgentsPanel({ sessionId, className }: { sessionId: string; className?: string }) {
  const { data } = useAiControl();
  const item = data?.find((i) => i.sessionId === sessionId);
  if (!item) return null;
  return <AgentsPanelBody item={item} className={className} />;
}

function AgentsPanelBody({ item, className }: { item: AiControlItem; className?: string }) {
  const t = useTranslations('analysis.quality.page');
  const { protocolCell, qualityCell, notes, href } = useAgentCells(item);
  return (
    <div className={cn('rounded-lg border bg-muted/30 p-3', className)}>
      <style>{`@keyframes ai-progress { 0% { left: -33%; } 100% { left: 100%; } }`}</style>
      <div className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-center">
        <div>
          <p className="mb-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{t('colProtocol')}</p>
          {protocolCell}
        </div>
        <div>
          <p className="mb-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{t('colQuality')}</p>
          {qualityCell}
        </div>
        {href ? (
          <Button size="sm" variant="ghost" className="justify-self-start" asChild>
            <Link href={href}>
              {t('open')}
              <ChevronRight className="ml-1 h-4 w-4" aria-hidden />
            </Link>
          </Button>
        ) : null}
      </div>
      {notes}
    </div>
  );
}

function Row({ item }: { item: AiControlItem }) {
  const t = useTranslations('analysis.quality.page');
  const locale = useLocale();
  const date = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const { protocolCell, qualityCell, notes, href } = useAgentCells(item);
  const ready = !!href;
  return (
    <li className="px-4 py-3">
      <div className={cn('space-y-3 md:space-y-0', GRID)}>
        <div className="min-w-0">
          <p className="line-clamp-2 text-sm font-medium leading-snug">{item.title}</p>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {item.category ? `${item.category} · ` : ''}
            {date.format(new Date(item.date))}
          </p>
        </div>
        <div>
          <CellLabel>{t('colProtocol')}</CellLabel>
          {protocolCell}
        </div>
        <div>
          <CellLabel>{t('colQuality')}</CellLabel>
          {qualityCell}
        </div>
        <div className="hidden md:block">
          {href && ready ? (
            <Button size="icon" variant="ghost" className="h-8 w-8" asChild>
              <Link href={href} aria-label={t('open')} title={t('open')}>
                <ChevronRight className="h-4 w-4" aria-hidden />
              </Link>
            </Button>
          ) : null}
        </div>
        {href && ready ? (
          <Button size="sm" variant="ghost" className="-ml-2 h-8 md:hidden" asChild>
            <Link href={href}>
              {t('open')}
              <ChevronRight className="ml-1 h-4 w-4" aria-hidden />
            </Link>
          </Button>
        ) : null}
      </div>
      {notes}
    </li>
  );
}

/**
 * «ИИ-контроль»: recorded lessons as one table — lesson, protocol (agent 1),
 * «Норма контроля» (agent 2) — with filters, live progress bars and the
 * buttons to run each agent. Lessons being processed come first.
 */
export function AiControlList() {
  const t = useTranslations('analysis.quality.page');
  const { data, isLoading } = useAiControl();
  const [filter, setFilter] = React.useState<Filter>('all');
  if (isLoading) {
    return <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" aria-label="…" />;
  }
  const all = [...(data ?? [])].sort(
    (x, y) =>
      Number(isRunning(y) || y.qualityRunning) - Number(isRunning(x) || x.qualityRunning) ||
      y.date.localeCompare(x.date),
  );
  if (all.length === 0) {
    return <p className="rounded-lg border border-dashed p-6 text-sm text-muted-foreground">{t('empty')}</p>;
  }
  const counts: Record<Filter, number> = {
    all: all.length,
    waiting: all.filter((i) => !hasProtocol(i)).length,
    failed: all.filter((i) => verdict(i) === 'fail').length,
    passed: all.filter((i) => verdict(i) === 'pass').length,
  };
  const rows = all.filter((i) =>
    filter === 'all' ? true : filter === 'waiting' ? !hasProtocol(i) : verdict(i) === (filter === 'failed' ? 'fail' : 'pass'),
  );
  const graded = all.map((i) => i.analysis?.report?.quality).filter((q): q is NonNullable<typeof q> => !!q);
  const avg = graded.length ? Math.round(graded.reduce((s, q) => s + q.total, 0) / graded.length) : null;
  const filters: { key: Filter; label: string }[] = [
    { key: 'all', label: t('filterAll') },
    { key: 'waiting', label: t('filterWaiting') },
    { key: 'failed', label: t('filterFailed') },
    { key: 'passed', label: t('filterPassed') },
  ];

  return (
    <div className="space-y-4">
      <style>{`@keyframes ai-progress { 0% { left: -33%; } 100% { left: 100%; } }`}</style>

      <div className="grid grid-cols-3 gap-3">
        {[
          { label: t('statPassed'), value: counts.passed, tone: 'text-emerald-600' },
          { label: t('statFailed'), value: counts.failed, tone: 'text-red-600' },
          { label: t('statAvg'), value: avg != null ? `${avg}/100` : '—', tone: '' },
        ].map((s) => (
          <div key={s.label} className="rounded-lg border bg-card p-3">
            <p className={cn('text-2xl font-bold tabular-nums', s.tone)}>{s.value}</p>
            <p className="text-xs text-muted-foreground">{s.label}</p>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap gap-2" role="tablist">
        {filters.map((f) => (
          <button
            key={f.key}
            type="button"
            role="tab"
            aria-selected={filter === f.key}
            onClick={() => setFilter(f.key)}
            className={cn(
              'rounded-full border px-3 py-1 text-sm transition-colors',
              filter === f.key ? 'border-primary bg-primary text-primary-foreground' : 'bg-card hover:bg-muted',
            )}
          >
            {f.label} <span className="tabular-nums opacity-70">{counts[f.key]}</span>
          </button>
        ))}
      </div>

      <div className="overflow-hidden rounded-lg border bg-card">
        <div className={cn('hidden border-b bg-muted/40 px-4 py-2 text-xs font-medium text-muted-foreground', GRID)}>
          <span>{t('colLesson')}</span>
          <span>{t('colProtocol')}</span>
          <span>{t('colQuality')}</span>
          <span />
        </div>
        {rows.length === 0 ? (
          <p className="p-6 text-sm text-muted-foreground">{t('noneInFilter')}</p>
        ) : (
          <ul className="divide-y">
            {rows.map((item) => (
              <Row key={item.sessionId} item={item} />
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
