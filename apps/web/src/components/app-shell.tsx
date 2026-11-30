'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import {
  BookOpen,
  Bot,
  Building2,
  FolderOpen,
  HelpCircle,
  History,
  KeyRound,
  LayoutDashboard,
  LogOut,
  ShieldCheck,
  Ticket,
  Trophy,
  Video,
  Wrench,
} from 'lucide-react';
import { Link, usePathname, useRouter } from '@/i18n/routing';
import { useAuthStore } from '@/lib/store/auth-store';
import { refreshAccessToken } from '@/lib/api/client';
import { useCompleteTour } from '@/lib/api/hooks/use-auth';
import { Brand } from '@/components/brand';
import { ThemeToggle } from '@/components/theme-toggle';
import { LocaleSwitcher } from '@/components/locale-switcher';
import { Button } from '@/components/ui/button';
import { OnboardingTour, type TourStep } from '@/components/tour/onboarding-tour';
import { cn } from '@/lib/utils';

/**
 * Chrome for every authenticated screen: top bar + left nav rail.
 * Nav is role-aware so students never hit teacher-only 403 pages.
 */
/**
 * Once per page load: refresh the login so the role and organization come
 * from the server, not from what this browser remembered. A trainer promoted
 * from student (or moved into a company) sees the new menu and lessons at
 * once, without logging out and in.
 */
let accountSynced = false;

export function AppShell({ children }: { children: ReactNode }) {
  useEffect(() => {
    if (accountSynced) return;
    accountSynced = true;
    const { accessToken, refreshToken, user } = useAuthStore.getState();
    if (user && (accessToken || refreshToken)) void refreshAccessToken();
  }, []);

  const t = useTranslations('nav');
  const ta = useTranslations('admin');
  const tt = useTranslations('tour');
  const tr = useTranslations('rating');
  const tcur = useTranslations('curator');
  const tvr = useTranslations('videoRoom');
  const tq = useTranslations('analysis.quality.page');
  const pathname = usePathname();
  const router = useRouter();
  const user = useAuthStore((s) => s.user);
  const setUser = useAuthStore((s) => s.setUser);
  const clear = useAuthStore((s) => s.clear);
  const completeTour = useCompleteTour();

  const role = user?.role;
  const isTeacher = role === 'teacher' || role === 'methodist' || role === 'admin';
  const isAdmin = role === 'admin';

  const nav = [
    // "Личный кабинет" now also holds Полезные ссылки/файлы and (for admins)
    // user management as tabs — see PersonalCabinetView — so staff no longer
    // gets separate top-level nav entries for either.
    // `tourId`/`tourText` drive the first-login onboarding tour below — every
    // nav entry doubles as one of its steps, so the tour can never drift
    // from whatever is actually in the sidebar for this role.
    {
      href: '/cabinet',
      label: t('cabinet'),
      icon: LayoutDashboard,
      tourId: 'cabinet',
      tourText: tt('cabinet'),
    },
    ...(isTeacher
      ? [
          {
            href: '/teacher/lessons',
            label: t('lessons'),
            icon: BookOpen,
            tourId: 'lessons',
            tourText: tt('lessonsTeacher'),
          },
        ]
      : [
          {
            href: '/lessons',
            label: t('lessons'),
            icon: BookOpen,
            tourId: 'lessons',
            tourText: tt('lessonsStudent'),
          },
        ]),
    // Student rating: staff see the whole table, students their own place
    // (team_lead has neither endpoint).
    ...(role === 'team_lead'
      ? []
      : [
          {
            href: isTeacher ? '/teacher/rating' : '/rating',
            label: tr('navLabel'),
            icon: Trophy,
            tourId: 'rating',
            tourText: isTeacher ? tr('tourStaff') : tr('tourStudent'),
          },
        ]),
    // Lesson recordings (server copies, Drive/YouTube status): staff only.
    ...(isTeacher
      ? [
          {
            href: '/teacher/recordings',
            label: tvr('recNav'),
            icon: Video,
            tourId: 'recordings',
            tourText: tvr('recTour'),
          },
        ]
      : []),
    // «ИИ-контроль»: lesson protocols + «Норма контроля», staff only.
    ...(isTeacher
      ? [
          {
            href: '/teacher/ai-control',
            label: tq('nav'),
            icon: ShieldCheck,
            tourId: 'ai-control',
            tourText: tq('tour'),
          },
        ]
      : []),
    // «ИИ-куратор»: staff only, next to the rating it is built on.
    ...(isTeacher
      ? [
          {
            href: '/teacher/curator',
            label: tcur('navLabel'),
            icon: Bot,
            tourId: 'curator',
            tourText: tcur('tour'),
          },
        ]
      : []),
    {
      href: '/join',
      label: t('join'),
      icon: KeyRound,
      tourId: 'join',
      tourText: tt('join'),
    },
    ...(isTeacher
      ? []
      : [
          {
            href: '/lessons/past',
            label: t('pastLessons'),
            icon: History,
            tourId: 'past-lessons',
            tourText: tt('pastLessons'),
          },
          {
            href: '/materials',
            label: t('materials'),
            icon: FolderOpen,
            tourId: 'materials',
            tourText: tt('materials'),
          },
        ]),
    {
      href: '/tools',
      label: t('tools'),
      icon: Wrench,
      tourId: 'tools',
      tourText: tt('tools'),
    },
    // Companies + their promo codes: one section, not two. A platform admin
    // sees every company (superset of the per-org view); a regular org
    // admin without platform access sees just their own org's codes.
    ...(user?.isPlatformAdmin
      ? [
          {
            href: '/platform/companies',
            label: t('platformCompanies'),
            icon: Building2,
            tourId: 'companies',
            tourText: tt('companiesPlatform'),
          },
        ]
      : isAdmin
        ? [
            {
              href: '/admin/promo-codes',
              label: ta('promoCodesNavLabel'),
              icon: Ticket,
              tourId: 'companies',
              tourText: tt('companiesOrg'),
            },
          ]
        : []),
  ];

  const tourSteps: TourStep[] = nav.map((item) => ({
    targetId: `nav-${item.tourId}`,
    text: item.tourText,
  }));

  const [tourOpen, setTourOpen] = useState(false);
  // Roles dismissed (skipped or finished) this mount, so an in-flight
  // `completeTour` mutation can't re-open the tour before it resolves — but
  // unlike a single one-shot flag, this still lets a *different* role (e.g.
  // after an admin promotes this user mid-session) auto-open its own tour.
  const dismissedRolesRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (!user || !role) return;
    if (tourSteps.length === 0) return;
    if (typeof window !== 'undefined' && window.innerWidth < 640) return;
    if (user.toursCompleted?.includes(role)) return;
    if (dismissedRolesRef.current.has(role)) return;
    setTourOpen(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, role]);

  function finishTour() {
    setTourOpen(false);
    if (role && user) {
      dismissedRolesRef.current.add(role);
      // Update the (persisted) store synchronously, not just on the
      // mutation's onSuccess — AppShell remounts fresh on every
      // client-side navigation (it's rendered per-page, not in a shared
      // layout), so if the user navigates before the request round-trips,
      // the next mount must already see this role as completed or the
      // tour would reopen right after being dismissed.
      if (!user.toursCompleted?.includes(role)) {
        setUser({ ...user, toursCompleted: [...user.toursCompleted, role] });
      }
      completeTour.mutate({ tourId: role });
    }
  }

  function logout() {
    clear();
    router.push('/login');
  }

  // The most specific nav entry wins, so "/lessons/past" does not also light
  // up "/lessons".
  const activeHref = nav
    .filter((item) =>
      item.href === '/join'
        ? pathname === '/join' || pathname.startsWith('/live')
        : pathname === item.href || pathname.startsWith(`${item.href}/`),
    )
    .sort((a, b) => b.href.length - a.href.length)[0]?.href;

  const initial =
    user?.fullName?.trim()?.[0]?.toUpperCase() ??
    user?.email?.[0]?.toUpperCase() ??
    '?';

  return (
    <div className="flex min-h-screen flex-col">
      <header className="sticky top-0 z-40 border-b bg-card">
        <div className="flex h-16 items-center justify-between gap-2 px-3 sm:gap-4 sm:px-6">
          <Link href="/cabinet" aria-label="AI Research Labs">
            <Brand />
          </Link>
          <div className="flex items-center gap-1 sm:gap-2">
            <LocaleSwitcher />
            <span className="hidden sm:inline-flex"><ThemeToggle /></span>
            {user ? (
              <>
                {tourSteps.length > 0 ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="hidden sm:inline-flex"
                    onClick={() => setTourOpen(true)}
                    aria-label={tt('replay')}
                    title={tt('replay')}
                  >
                    <HelpCircle />
                  </Button>
                ) : null}
                <span className="flex items-center gap-2 pl-1">
                  <span
                    className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-primary text-sm font-semibold text-primary-foreground"
                    title={user.fullName ?? user.email}
                  >
                    {initial}
                  </span>
                  <span className="hidden max-w-[12rem] truncate text-sm font-medium md:inline">
                    {user.fullName ?? user.email}
                  </span>
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  onClick={logout}
                  aria-label={t('logout')}
                >
                  <LogOut />
                </Button>
              </>
            ) : null}
          </div>
        </div>
      </header>

      <div className="flex flex-1">
        {/* `children` stays first in the DOM (and thus first in keyboard/
         * screen-reader tab order, right after the header) — `order-first`
         * on the nav below pulls it left purely visually, so users don't
         * have to tab through the whole nav list to reach the page content
         * on every route. */}
        <div className="min-w-0 flex-1 pb-20 sm:pb-0">{children}</div>

        <nav
          aria-label="Main"
          className="sticky top-16 order-first hidden h-[calc(100vh-4rem)] w-60 shrink-0 flex-col gap-1 overflow-y-auto border-r bg-card p-3 sm:flex"
        >
          {nav.map((item) => {
            const active = item.href === activeHref;
            const Icon = item.icon;
            return (
              <Link
                key={item.href}
                href={item.href}
                data-tour-id={`nav-${item.tourId}`}
                aria-current={active ? 'page' : undefined}
                className={cn(
                  'relative flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  active
                    ? 'bg-primary/10 text-primary before:absolute before:inset-y-2 before:left-0 before:w-1 before:rounded-full before:bg-primary'
                    : 'text-muted-foreground hover:bg-accent hover:text-foreground',
                )}
              >
                <Icon className="h-[18px] w-[18px] shrink-0" />
                <span className="truncate">{item.label}</span>
              </Link>
            );
          })}
        </nav>
      </div>

      {/* Phones: the sidebar becomes a bottom tab bar, always within reach. */}
      <nav
        aria-label="Main"
        className="fixed inset-x-0 bottom-0 z-40 flex overflow-x-auto border-t bg-card pb-[env(safe-area-inset-bottom)] sm:hidden"
      >
        {nav.map((item) => {
          const active = item.href === activeHref;
          const Icon = item.icon;
          return (
            <Link
              key={item.href}
              href={item.href}
              aria-current={active ? 'page' : undefined}
              className={cn(
                'flex min-w-[4.5rem] flex-1 flex-col items-center gap-1 px-1 pb-2 pt-2.5 text-[11px] font-medium leading-tight transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
                active ? 'text-primary' : 'text-muted-foreground',
              )}
            >
              <span
                className={cn(
                  'flex h-7 w-12 items-center justify-center rounded-full transition-colors',
                  active && 'bg-primary/10',
                )}
              >
                <Icon className="h-5 w-5" />
              </span>
              <span className="max-w-full truncate">{item.label}</span>
            </Link>
          );
        })}
      </nav>

      <OnboardingTour steps={tourSteps} open={tourOpen} onFinish={finishTour} />
    </div>
  );
}
