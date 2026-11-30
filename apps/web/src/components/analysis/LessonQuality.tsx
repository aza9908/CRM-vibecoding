'use client';

import * as React from 'react';
import { useTranslations } from 'next-intl';
import { Loader2, ShieldAlert, ShieldCheck } from 'lucide-react';
import type { LessonAnalysis, LessonQuality } from '@lms/shared';
import { cn } from '@/lib/utils';

/** Pass / fail chip for lists («ИИ-контроль»). */
export function QualityBadge({ quality, className }: { quality: LessonQuality; className?: string }) {
  const t = useTranslations('analysis.quality.page');
  const pass = quality.verdict === 'pass';
  const Icon = pass ? ShieldCheck : ShieldAlert;
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold',
        pass ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400' : 'bg-red-500/15 text-red-700 dark:text-red-400',
        className,
      )}
    >
      <Icon className="h-3.5 w-3.5" aria-hidden />
      {pass ? t('passed') : t('notPassed')} · {quality.total}
    </span>
  );
}

/**
 * «Норма контроля» — the second AI agent's grade of the trainer: verdict,
 * total, per-criterion scores with the reason, a note to the trainer and what
 * must change before the next lesson.
 */
export function LessonQualityView({ analysis }: { analysis: LessonAnalysis }) {
  const t = useTranslations('analysis.quality');
  const q = analysis.report?.quality;
  if (!q) {
    if (analysis.status !== 'done' || !analysis.report?.protocol) return null;
    return (
      <p className="flex items-center gap-2 rounded-md border border-dashed px-3 py-2 text-xs text-muted-foreground">
        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
        {t('pending')}
      </p>
    );
  }
  const pass = q.verdict === 'pass';
  const Icon = pass ? ShieldCheck : ShieldAlert;
  return (
    <section
      data-lesson-quality
      className={cn(
        'space-y-3 rounded-lg border p-4',
        pass ? 'border-emerald-500/40 bg-emerald-500/5' : 'border-red-500/40 bg-red-500/5',
      )}
    >
      <header className="flex flex-wrap items-center gap-3">
        <span
          className={cn(
            'flex h-10 w-10 shrink-0 items-center justify-center rounded-full',
            pass ? 'bg-emerald-500/15 text-emerald-600' : 'bg-red-500/15 text-red-600',
          )}
        >
          <Icon className="h-5 w-5" aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-semibold">{pass ? t('pass') : t('fail')}</h3>
          <p className="text-xs text-muted-foreground">{t('rule')}</p>
        </div>
        <div className="text-right">
          <span className="text-2xl font-bold tabular-nums">{q.total}</span>
          <span className="ml-1 text-xs text-muted-foreground">{t('total')}</span>
        </div>
      </header>

      <ul className="space-y-2">
        {q.criteria.map((c) => (
          <li key={c.key} className="text-xs">
            <div className="flex items-center gap-2">
              <span className="w-40 shrink-0 truncate font-medium">{t(`criteria.${c.key}`)}</span>
              <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted">
                <span
                  className={cn('block h-full rounded-full', c.score >= 7 ? 'bg-emerald-500' : c.score >= 4 ? 'bg-amber-500' : 'bg-red-500')}
                  style={{ width: `${c.score * 10}%` }}
                />
              </span>
              <span className="w-8 shrink-0 text-right tabular-nums">{c.score}</span>
            </div>
            <p className="mt-0.5 pl-0 text-muted-foreground sm:pl-[10.5rem]">{c.comment}</p>
          </li>
        ))}
      </ul>

      <div className="rounded-md bg-background/70 p-3 text-sm">
        <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t('forTrainer')}</p>
        <p className="whitespace-pre-line leading-relaxed">{q.forTrainer}</p>
      </div>
      {q.mustFix.length > 0 ? (
        <div className="text-sm">
          <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t('mustFix')}</p>
          <ul className="list-disc space-y-1 pl-5">
            {q.mustFix.map((m, i) => (
              <li key={i}>{m}</li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}
