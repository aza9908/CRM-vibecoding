'use client';

import * as React from 'react';
import { useTranslations, useLocale } from 'next-intl';
import { ChevronRight, ClipboardList, Loader2 } from 'lucide-react';
import { Link } from '@/i18n/routing';
import { useOrgAnalyses } from '@/lib/api/lesson-analysis';
import { QualityBadge } from '@/components/analysis/LessonQuality';

/**
 * «ИИ-контроль»: every lesson protocol of the organisation with agent 2's
 * «Норма контроля» verdict, newest first, plus a small summary on top.
 */
export function AiControlList() {
  const t = useTranslations('analysis.quality.page');
  const locale = useLocale();
  const { data, isLoading } = useOrgAnalyses();
  if (isLoading) {
    return <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" aria-label="…" />;
  }
  const rows = (data ?? []).filter((a) => a.status !== 'failed' || a.audioSource === 'recording');
  if (rows.length === 0) {
    return <p className="rounded-lg border border-dashed p-6 text-sm text-muted-foreground">{t('empty')}</p>;
  }
  const graded = rows.map((a) => a.report?.quality).filter((q): q is NonNullable<typeof q> => !!q);
  const passed = graded.filter((q) => q.verdict === 'pass').length;
  const avg = graded.length ? Math.round(graded.reduce((s, q) => s + q.total, 0) / graded.length) : null;
  const date = new Intl.DateTimeFormat(locale, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

  return (
    <div className="space-y-4">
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
        {rows.map((a) => {
          const q = a.report?.quality;
          const status =
            a.status === 'queued' || a.status === 'processing' ? (
              <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
                {t('inProgress')} · {Math.round(a.progress)}%
              </span>
            ) : a.status === 'failed' ? (
              <span className="text-xs text-red-600">{t('failed')}</span>
            ) : q ? (
              <QualityBadge quality={q} />
            ) : (
              <span className="text-xs text-muted-foreground">{t('noQuality')}</span>
            );
          const body = (
            <div className="flex items-center gap-3 px-4 py-3">
              <ClipboardList className="h-4 w-4 shrink-0 text-primary" aria-hidden />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{a.title}</p>
                <p className="text-xs text-muted-foreground">{date.format(new Date(a.createdAt))}</p>
              </div>
              {status}
              {a.lessonId ? <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden /> : null}
            </div>
          );
          return (
            <li key={a.id}>
              {a.lessonId ? (
                <Link
                  href={`/teacher/lessons/${a.lessonId}/reports/${a.sessionId}`}
                  className="block hover:bg-muted/50"
                  aria-label={t('open')}
                >
                  {body}
                </Link>
              ) : (
                body
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
