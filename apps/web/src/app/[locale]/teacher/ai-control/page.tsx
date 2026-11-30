import { setRequestLocale, getTranslations } from 'next-intl/server';
import { AppShell } from '@/components/app-shell';
import { AiControlList } from '@/components/analysis/AiControlList';

export default async function AiControlPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  const t = await getTranslations('analysis.quality.page');
  return (
    <AppShell>
      <main className="container max-w-4xl py-8">
        <h1 className="mb-1 text-2xl font-semibold tracking-tight">{t('title')}</h1>
        <p className="mb-6 text-sm text-muted-foreground">{t('hint')}</p>
        <AiControlList />
      </main>
    </AppShell>
  );
}
