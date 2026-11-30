'use client';

import * as React from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { ChevronRight, ClipboardList, FileText, Loader2, ShieldCheck } from 'lucide-react';
import type { AiControlItem } from '@lms/shared';
import { Link } from '@/i18n/routing';
import { Button } from '@/components/ui/button';
import { ApiError } from '@/lib/api/client';
import { useAiControl, useStartProtocol, useStartQuality } from '@/lib/api/lesson-analysis';
import { QualityBadge } from '@/components/analysis/LessonQuality';
import { cn } from '@/lib/utils';

const running = (i: AiControlItem) =>
  i.analysis?.status === 'queued' || i.analysis?.status === 'processing';

/** A labelled progress bar; without `value` it runs as an indeterminate stripe. */
function Progress({ label, value }: { label: string; value?: number }) {
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1">
          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
          {label}
        </span>
        {value != null ? <span className="tabular-nums">{Math.round(value)}%</span> : null}
      </div>
      <div
        className="relative h-2 overflow-hidden rounded-full bg-muted"
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={value != null ? Math.round(value) : undefined}
      >
        {value != null ? (
          <div className="h-full rounded-full bg-primary transition-all duration-700" style={{ width: `${Math.max(3, value)}%` }} />
        ) : (
          <div className="absolute inset-y-0 w-1/3 animate-[ai-progress_1.4s_ease-in-out_infinite] rounded-full bg-primary" />
        )}
      </div>
    </div>
  );
}

function errorText(err: unknown, t: (k: string) => string): string {
  if (err instanceof ApiError) {
    if (err.status === 429) return /ai_budget/.test(err.message) ? t('budget') : t('tooMany');
    if (err.status === 404) return t('noRecording');
  }
  return t('error');
}

function Row({ item }: { item: AiControlItem }) {
  const t = useTranslations('analysis.quality.page');
  const ts = useTranslations('analysis.stage');
  const locale = useLocale();
  const protocol = useStartProtocol();
  const quality = useStartQuality();
  const a = item.analysis;
  const hasProtocol = a?.status === 'done' && !!a.report?.protocol;
  const q = a?.report?.quality;
  const date = new Intl.DateTimeFormat(locale, { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  const canGenerate = item.hasRecording && !running(item) && !hasProtocol;
  const canEvaluate = hasProtocol && !item.qualityRunning;
  const err = protocol.error ?? quality.error;

  return (
    <li className="space-y-3 px-4 py-4">
      <div className="flex items-start gap-3">
        <ClipboardList className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium">{item.title}</p>
          <p className="text-xs text-muted-foreground">
            {date.format(new Date(item.date))}
            {!item.hasRecording && !a ? ` · ${t('noRecording')}` : ''}
          </p>
        </div>
        {q && !item.qualityRunning ? <QualityBadge quality={q} /> : null}
      </div>

      {/* Agent 1 — protocol */}
      {running(item) ? (
        <Progress label={`${t('agent1')}: ${ts(a!.stage)}`} value={a!.progress} />
      ) : null}
      {/* Agent 2 — «Норма контроля» */}
      {item.qualityRunning ? <Progress label={`${t('agent2')}: ${t('evaluating')}`} /> : null}

      <div className="flex flex-wrap items-center gap-2">
        {canGenerate ? (
          <Button
            size="sm"
            onClick={() => protocol.mutate({ sessionId: item.sessionId, locale })}
            disabled={protocol.isPending}
          >
            <FileText className="mr-1.5 h-4 w-4" aria-hidden />
            {a?.status === 'failed' ? t('regenerate') : t('generate')}
          </Button>
        ) : null}
        {hasProtocol ? (
          <Button
            size="sm"
            variant={q ? 'outline' : 'default'}
            onClick={() => quality.mutate(item.sessionId)}
            disabled={!canEvaluate || quality.isPending}
          >
            <ShieldCheck className="mr-1.5 h-4 w-4" aria-hidden />
            {q ? t('reevaluate') : t('evaluate')}
          </Button>
        ) : null}
        {a && item.lessonId ? (
          <Button size="sm" variant="ghost" asChild>
            <Link href={`/teacher/lessons/${item.lessonId}/reports/${item.sessionId}`}>
              {t('open')}
              <ChevronRight className="ml-1 h-4 w-4" aria-hidden />
            </Link>
          </Button>
        ) : null}
        {a?.status === 'failed' && !protocol.isPending ? (
          <span className="text-xs text-red-600">{t('failed')}</span>
        ) : null}
      </div>
      {err ? <p className={cn('text-xs text-red-600')}>{errorText(err, t)}</p> : null}
    </li>
  );
}

/**
 * «ИИ-контроль»: every recorded lesson of the organisation with two buttons —
 * agent 1 «Сформировать протокол» and agent 2 «Оценить тренера» — and a live
 * progress bar for each, plus a small summary on top.
 */
export function AiControlList() {
  const t = useTranslations('analysis.quality.page');
  const { data, isLoading } = useAiControl();
  if (isLoading) {
    return <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" aria-label="…" />;
  }
  const rows = data ?? [];
  if (rows.length === 0) {
    return <p className="rounded-lg border border-dashed p-6 text-sm text-muted-foreground">{t('empty')}</p>;
  }
  const graded = rows.map((i) => i.analysis?.report?.quality).filter((q): q is NonNullable<typeof q> => !!q);
  const passed = graded.filter((q) => q.verdict === 'pass').length;
  const avg = graded.length ? Math.round(graded.reduce((s, q) => s + q.total, 0) / graded.length) : null;

  return (
    <div className="space-y-4">
      <style>{`@keyframes ai-progress { 0% { left: -33%; } 100% { left: 100%; } }`}</style>
      <div className="grid grid-cols-3 gap-3">
        {[
          { label: t('statPassed'), value: passed },
          { label: t('statFailed'), value: graded.length - passed },
          { label: t('statAvg'), value: avg ?? '—' },
        ].map((s) => (
          <div key={s.label} className="rounded-lg border bg-card p-3">
            <p className="text-2xl font-bold tabular-nums">{s.value}</p>
            <p className="text-xs text-muted-foreground">{s.label}</p>
          </div>
        ))}
      </div>
      <ul className="divide-y rounded-lg border bg-card">
        {rows.map((item) => (
          <Row key={item.sessionId} item={item} />
        ))}
      </ul>
    </div>
  );
}
