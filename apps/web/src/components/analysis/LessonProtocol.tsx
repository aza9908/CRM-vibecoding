'use client';

import * as React from 'react';
import { useTranslations } from 'next-intl';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  CircleDashed,
  CircleSlash,
  ClipboardList,
  Clock,
  Copy,
  Gavel,
  HelpCircle,
  ListChecks,
  MessageSquare,
  NotebookPen,
  PlusCircle,
  Printer,
  RefreshCw,
  Send,
  ThumbsUp,
  UserX,
  WifiOff,
} from 'lucide-react';
import type {
  LessonAnalysis,
  LessonProtocol,
  LessonProtocolAgendaStatus,
  LessonSignals,
} from '@lms/shared';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

type T = ReturnType<typeof useTranslations>;

function Stamp({ at }: { at?: string }) {
  if (!at) return null;
  return (
    <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-muted px-2 py-0.5 font-mono text-[11px] font-medium tabular-nums text-muted-foreground">
      <Clock className="h-3 w-3" aria-hidden />
      {at}
    </span>
  );
}

function Block({
  icon: Icon,
  title,
  children,
  className,
}: {
  icon: React.ComponentType<{ className?: string }>;
  title: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section className={cn('protocol-block space-y-2 break-inside-avoid', className)}>
      <h4 className="flex items-center gap-2 text-sm font-semibold">
        <Icon className="h-4 w-4 shrink-0 text-primary" aria-hidden />
        {title}
      </h4>
      {children}
    </section>
  );
}

const AGENDA_ICON: Record<LessonProtocolAgendaStatus, React.ComponentType<{ className?: string }>> = {
  covered: CheckCircle2,
  partly: CircleDashed,
  skipped: CircleSlash,
  extra: PlusCircle,
};
const AGENDA_TONE: Record<LessonProtocolAgendaStatus, string> = {
  covered: 'text-success',
  partly: 'text-warning-foreground dark:text-warning',
  skipped: 'text-destructive',
  extra: 'text-primary',
};

/** Numbers the server collected (not written by the model). */
function Facts({ s, t }: { s: LessonSignals; t: T }) {
  const tiles: { label: string; value: string }[] = [];
  if (s.attendance) {
    tiles.push({ label: t('facts.joined'), value: String(s.attendance.joined) });
    if (s.attendance.peak != null) tiles.push({ label: t('facts.peak'), value: String(s.attendance.peak) });
    if (s.attendance.leftEarly != null)
      tiles.push({ label: t('facts.leftEarly'), value: String(s.attendance.leftEarly) });
  }
  if (s.chat) tiles.push({ label: t('facts.chat'), value: `${s.chat.messages} / ${s.chat.questions}` });
  if (s.qa) tiles.push({ label: t('facts.qa'), value: `${s.qa.answered} / ${s.qa.asked}` });
  if (s.tech?.length) {
    const minutes = Math.round(s.tech.reduce((sum, x) => sum + x.minutes, 0));
    tiles.push({ label: t('facts.tech'), value: t('minutes', { n: minutes }) });
  }
  const tasks = s.tasks ?? [];
  if (tiles.length === 0 && tasks.length === 0) return null;
  return (
    <div className="space-y-3">
      {tiles.length > 0 ? (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
          {tiles.map((x) => (
            <div key={x.label} className="rounded-lg border p-2">
              <p className="text-[11px] uppercase tracking-wide text-muted-foreground">{x.label}</p>
              <p className="text-base font-bold tabular-nums">{x.value}</p>
            </div>
          ))}
        </div>
      ) : null}
      {tasks.length > 0 ? (
        <details className="rounded-lg border p-2 text-xs">
          <summary className="cursor-pointer font-medium">{t('facts.tasks', { n: tasks.length })}</summary>
          <ul className="mt-2 space-y-1">
            {tasks.map((x, i) => {
              const pct = x.total ? Math.round((x.answered / x.total) * 100) : 0;
              return (
                <li key={i} className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 truncate">{x.title}</span>
                  <span className="h-1.5 w-24 shrink-0 overflow-hidden rounded-full bg-muted">
                    <span className="block h-full rounded-full bg-primary" style={{ width: `${pct}%` }} />
                  </span>
                  <span className="w-12 shrink-0 text-right tabular-nums">
                    {x.answered}/{x.total}
                  </span>
                </li>
              );
            })}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

/** Plain text of the protocol, for «Скопировать протокол». */
export function protocolAsText(a: LessonAnalysis, p: LessonProtocol, t: T): string {
  const out: string[] = [`${t('title')} — ${a.title}`];
  const list = (title: string, items: string[] | undefined) => {
    if (!items?.length) return;
    out.push('', `${title}:`, ...items.map((x) => `• ${x}`));
  };
  if (p.agenda?.length) {
    out.push('', `${t('agenda')}:`);
    for (const x of p.agenda)
      out.push(`• [${t(`status.${x.status}`)}] ${x.title}${x.at ? ` (${x.at})` : ''}${x.note ? ` — ${x.note}` : ''}`);
  }
  if (p.timeline?.length) {
    out.push('', `${t('timeline')}:`);
    for (const x of p.timeline) out.push(`${x.at}  ${x.topic}${x.note ? ` — ${x.note}` : ''}`);
  }
  list(t('decisions'), p.decisions);
  list(t('homework'), p.homework);
  list(
    t('openQuestions'),
    p.openQuestions?.map((q) => `${q.question}${q.at ? ` (${q.at})` : ''}`),
  );
  list(t('struggled'), p.struggled?.map((x) => `${x.learner} — ${x.reason}`));
  list(t('silent'), p.silent);
  list(
    t('techIssues'),
    p.techIssues?.map((x) => `${x.problem}${x.minutesLost != null ? ` (${t('minutes', { n: x.minutesLost })})` : ''}${x.note ? ` — ${x.note}` : ''}`),
  );
  list(t('keep'), p.keep?.map((x) => `${x.title}${x.evidence ? ` — ${x.evidence}` : ''}`));
  list(
    t('change'),
    p.change?.map((x) => `${x.title}: ${x.action} (${t('evidence')}: ${x.evidence}${x.at ? `, ${x.at}` : ''})`),
  );
  if (p.studentMessage) out.push('', `${t('studentMessage')}:`, p.studentMessage);
  list(t('nextLesson'), p.nextLessonNote);
  return out.join('\n');
}

/** Print only this element: a new window with the page's styles. */
function printElement(el: HTMLElement, title: string) {
  const w = window.open('', '_blank', 'width=900,height=1000');
  if (!w) {
    window.print();
    return;
  }
  const styles = Array.from(document.querySelectorAll('link[rel="stylesheet"], style'))
    .map((n) => n.outerHTML)
    .join('\n');
  const escaped = title.replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' })[c] ?? c);
  w.document.write(
    `<!doctype html><html lang="${document.documentElement.lang || 'ru'}"><head><meta charset="utf-8"><title>${escaped}</title>${styles}<style>body{background:#fff;color:#111;padding:24px} [data-protocol-actions]{display:none!important} details{display:block} details>*{display:block}</style></head><body>${el.outerHTML}</body></html>`,
  );
  w.document.close();
  w.focus();
  // Give the stylesheets a moment to load.
  w.setTimeout(() => {
    w.print();
  }, 400);
}

function useCopy() {
  const [copied, setCopied] = React.useState<string | null>(null);
  const copy = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(key);
      window.setTimeout(() => setCopied((c) => (c === key ? null : c)), 1800);
    } catch {
      setCopied(null);
    }
  };
  return { copied, copy };
}

/**
 * «Протокол урока» — the trainer's take-away after the lesson: agenda covered
 * vs planned, timeline, decisions / homework, open questions, struggling and
 * silent learners, technical losses, keep / change, a ready message to the
 * students (copy button) and a note for the next lesson. Printable.
 */
export function LessonProtocolView({
  analysis,
  onRegenerate,
  regenerating,
}: {
  analysis: LessonAnalysis;
  onRegenerate?: () => void;
  regenerating?: boolean;
}) {
  const t = useTranslations('analysis.protocol');
  const ref = React.useRef<HTMLDivElement>(null);
  const { copied, copy } = useCopy();
  const p = analysis.report?.protocol;
  const signals = analysis.report?.signals;
  if (!p) return null;

  const has = (v: unknown[] | undefined) => !!v && v.length > 0;
  const dateLabel = new Date(analysis.finishedAt ?? analysis.createdAt).toLocaleString(undefined, {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

  return (
    <div
      ref={ref}
      data-lesson-protocol
      className="space-y-4 rounded-lg border-2 border-primary/30 bg-background p-4"
    >
      <header className="flex flex-wrap items-start gap-3">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
          <ClipboardList className="h-4 w-4" aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="text-base font-semibold">{t('title')}</h3>
          <p className="text-xs text-muted-foreground">
            {analysis.title} · {dateLabel}
            {analysis.audioSource === 'recording' ? ` · ${t('fromRecording')}` : ''}
          </p>
        </div>
        <div className="flex flex-wrap gap-2" data-protocol-actions>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void copy('all', protocolAsText(analysis, p, t))}
          >
            {copied === 'all' ? <Check /> : <Copy />}
            {copied === 'all' ? t('copied') : t('copyAll')}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => ref.current && printElement(ref.current, `${t('title')} — ${analysis.title}`)}
          >
            <Printer />
            {t('print')}
          </Button>
          {onRegenerate ? (
            <Button type="button" variant="ghost" size="sm" onClick={onRegenerate} disabled={regenerating}>
              <RefreshCw className={cn(regenerating && 'animate-spin')} />
              {t('regenerate')}
            </Button>
          ) : null}
        </div>
      </header>

      {signals ? <Facts s={signals} t={t} /> : null}

      <div className="grid gap-5 md:grid-cols-2">
        {has(p.agenda) ? (
          <Block icon={ListChecks} title={t('agenda')}>
            <ul className="space-y-1.5">
              {p.agenda!.map((x, i) => {
                const Icon = AGENDA_ICON[x.status];
                return (
                  <li key={i} className="flex items-start gap-2 text-sm leading-snug">
                    <Icon className={cn('mt-0.5 h-4 w-4 shrink-0', AGENDA_TONE[x.status])} aria-hidden />
                    <span className="min-w-0 flex-1">
                      <span className="font-medium">{x.title}</span>
                      <span className="ml-1.5 text-xs text-muted-foreground">({t(`status.${x.status}`)})</span>
                      {x.note ? <span className="block text-xs text-muted-foreground">{x.note}</span> : null}
                    </span>
                    <Stamp at={x.at} />
                  </li>
                );
              })}
            </ul>
          </Block>
        ) : null}

        {has(p.timeline) ? (
          <Block icon={Clock} title={t('timeline')}>
            <ol className="space-y-1.5 border-l-2 border-muted pl-3">
              {p.timeline!.map((x, i) => (
                <li key={i} className="text-sm leading-snug">
                  <span className="mr-2 font-mono text-[11px] tabular-nums text-muted-foreground">{x.at}</span>
                  <span className="font-medium">{x.topic}</span>
                  {x.note ? <span className="text-muted-foreground"> — {x.note}</span> : null}
                </li>
              ))}
            </ol>
          </Block>
        ) : null}

        <Block icon={Gavel} title={t('decisionsHomework')}>
          {has(p.decisions) ? (
            <div>
              <p className="text-xs font-semibold text-muted-foreground">{t('decisions')}</p>
              <ul className="ml-4 list-disc space-y-1 text-sm">
                {p.decisions!.map((x, i) => (
                  <li key={i}>{x}</li>
                ))}
              </ul>
            </div>
          ) : null}
          <div>
            <p className="text-xs font-semibold text-muted-foreground">{t('homework')}</p>
            {has(p.homework) ? (
              <ul className="ml-4 list-disc space-y-1 text-sm">
                {p.homework!.map((x, i) => (
                  <li key={i}>{x}</li>
                ))}
              </ul>
            ) : (
              <p className="text-xs text-muted-foreground">{t('noHomework')}</p>
            )}
          </div>
        </Block>

        <Block icon={HelpCircle} title={t('openQuestions')}>
          {has(p.openQuestions) ? (
            <ul className="space-y-1.5">
              {p.openQuestions!.map((q, i) => (
                <li key={i} className="flex items-start gap-2 text-sm leading-snug">
                  <span className="min-w-0 flex-1">
                    {q.question}
                    {q.source ? (
                      <span className="ml-1.5 text-xs text-muted-foreground">({t(`source.${q.source}`)})</span>
                    ) : null}
                  </span>
                  <Stamp at={q.at} />
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-muted-foreground">{t('noOpenQuestions')}</p>
          )}
        </Block>

        {has(p.struggled) || has(p.silent) ? (
          <Block icon={UserX} title={t('learners')}>
            {has(p.struggled) ? (
              <div>
                <p className="text-xs font-semibold text-muted-foreground">{t('struggled')}</p>
                <ul className="space-y-1 text-sm">
                  {p.struggled!.map((x, i) => (
                    <li key={i}>
                      <span className="font-medium">{x.learner}</span>
                      <span className="text-muted-foreground"> — {x.reason}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            {has(p.silent) ? (
              <div>
                <p className="text-xs font-semibold text-muted-foreground">{t('silent')}</p>
                <p className="flex flex-wrap gap-1.5 text-xs">
                  {p.silent!.map((x) => (
                    <span key={x} className="rounded-full bg-muted px-2 py-0.5">
                      {x}
                    </span>
                  ))}
                </p>
              </div>
            ) : null}
          </Block>
        ) : null}

        {has(p.techIssues) || p.techMinutesLost != null ? (
          <Block icon={WifiOff} title={t('techIssues')}>
            {p.techMinutesLost != null ? (
              <p className="text-sm font-medium">{t('techLost', { n: p.techMinutesLost })}</p>
            ) : null}
            <ul className="space-y-1 text-sm">
              {(p.techIssues ?? []).map((x, i) => (
                <li key={i}>
                  <span className="font-medium">{x.problem}</span>
                  {x.minutesLost != null ? (
                    <span className="text-muted-foreground"> · {t('minutes', { n: x.minutesLost })}</span>
                  ) : null}
                  {x.note ? <span className="block text-xs text-muted-foreground">{x.note}</span> : null}
                </li>
              ))}
            </ul>
          </Block>
        ) : null}

        {has(p.keep) ? (
          <Block icon={ThumbsUp} title={t('keep')}>
            <ul className="space-y-1.5">
              {p.keep!.map((x, i) => (
                <li key={i} className="rounded-md border border-success/30 bg-success/5 p-2 text-sm">
                  <span className="font-medium">{x.title}</span>
                  {x.evidence ? <span className="block text-xs text-muted-foreground">{x.evidence}</span> : null}
                </li>
              ))}
            </ul>
          </Block>
        ) : null}

        {has(p.change) ? (
          <Block icon={AlertTriangle} title={t('change')}>
            <ol className="space-y-1.5">
              {p.change!.map((x, i) => (
                <li key={i} className="rounded-md border border-warning/40 bg-warning/5 p-2 text-sm">
                  <div className="flex items-start justify-between gap-2">
                    <span className="font-semibold">
                      {i + 1}. {x.title}
                    </span>
                    <Stamp at={x.at} />
                  </div>
                  <p className="mt-0.5">{x.action}</p>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {t('evidence')}: {x.evidence}
                  </p>
                </li>
              ))}
            </ol>
          </Block>
        ) : null}
      </div>

      {p.studentMessage ? (
        <Block icon={Send} title={t('studentMessage')} className="rounded-lg border border-primary/30 bg-primary/5 p-3">
          <p className="whitespace-pre-wrap text-sm leading-relaxed">{p.studentMessage}</p>
          <div data-protocol-actions>
            <Button
              type="button"
              size="sm"
              onClick={() => void copy('message', p.studentMessage ?? '')}
            >
              {copied === 'message' ? <Check /> : <MessageSquare />}
              {copied === 'message' ? t('copied') : t('copyMessage')}
            </Button>
          </div>
        </Block>
      ) : null}

      {has(p.nextLessonNote) ? (
        <Block icon={NotebookPen} title={t('nextLesson')}>
          <ol className="ml-4 list-decimal space-y-1 text-sm">
            {p.nextLessonNote!.map((x, i) => (
              <li key={i}>{x}</li>
            ))}
          </ol>
        </Block>
      ) : null}
    </div>
  );
}
