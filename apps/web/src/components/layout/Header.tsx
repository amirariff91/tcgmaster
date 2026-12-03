import * as React from 'react';
import {
  Menu,
  X,
  Settings,
  LogOut,
  Bell,
  FolderOpen,
  ChevronRight,
  TrendingUp,
  Layers,
  Palette,
} from 'lucide-react';
import { cn } from '../../lib/cn';
import { authClient } from '../../lib/auth-client';
import { CurrencyToggle } from '../ui/CurrencyToggle';

interface HeaderUser {
  id: string;
  email: string;
  name: string;
  image?: string | null;
}

interface HeaderProps {
  initialUser: HeaderUser | null;
  currentPath: string;
}

const mainNavItems = [
  { label: 'Prices', href: '/search' },
  { label: 'Decks', href: '/decks' },
  { label: 'Artists', href: '/artists' },
];

const userMenuItems = [
  { label: 'Collection', href: '/collection', icon: FolderOpen },
  { label: 'Alerts', href: '/alerts', icon: Bell },
  { label: 'Settings', href: '/settings', icon: Settings },
];

export function Header({ initialUser, currentPath }: HeaderProps) {
  const [user, setUser] = React.useState<HeaderUser | null>(initialUser);
  const [isMobileMenuOpen, setIsMobileMenuOpen] = React.useState(false);
  const [isUserMenuOpen, setIsUserMenuOpen] = React.useState(false);
  const userMenuRef = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    if (!isUserMenuOpen) return;
    const onPointerDown = (event: Event) => {
      if (event.target instanceof Node && !userMenuRef.current?.contains(event.target)) {
        setIsUserMenuOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setIsUserMenuOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [isUserMenuOpen]);

  const handleSignOut = async () => {
    setIsUserMenuOpen(false);
    const { error } = await authClient.signOut();
    if (!error) {
      setUser(null);
      window.location.href = '/';
    }
  };

  const initials = (user?.name || user?.email || 'U').slice(0, 2).toUpperCase();

  return (
    <>
      <header className="fixed top-4 left-1/2 -translate-x-1/2 z-50 w-[95%] max-w-3xl rounded-full border border-white/10 bg-white/5 backdrop-blur-md shadow-2xl transition-all duration-300">
        <div className="flex h-14 items-center justify-between px-4 sm:px-6 relative">
          <div className="flex items-center gap-8">
            <a href="/" className="flex items-center gap-2 select-none group">
              <span
                className="text-orange-500 font-black text-2xl italic tracking-tighter transition-transform group-hover:scale-105"
                style={{ fontFamily: 'Impact, sans-serif' }}
              >
                TM
              </span>
            </a>

            <nav className="hidden md:flex items-center gap-2">
              {mainNavItems.map((item) => {
                const isActive = currentPath.startsWith(item.href);
                return (
                  <a
                    key={item.href}
                    href={item.href}
                    className={cn(
                      'px-4 py-2 rounded-full text-xs font-bold tracking-widest uppercase transition-all duration-300',
                      isActive
                        ? 'bg-white/10 text-white'
                        : 'text-zinc-400 hover:text-white hover:bg-white/5',
                    )}
                  >
                    {item.label}
                  </a>
                );
              })}
            </nav>
          </div>

          <div className="flex items-center gap-3">
            <div className="hidden md:flex items-center gap-3">
              <CurrencyToggle />

              {user ? (
                <div className="relative" ref={userMenuRef}>
                  <button
                    type="button"
                    onClick={() => setIsUserMenuOpen((o) => !o)}
                    aria-label={isUserMenuOpen ? 'Close account menu' : 'Open account menu'}
                    aria-expanded={isUserMenuOpen}
                    className="h-9 w-9 rounded-full bg-white/10 hover:bg-white/20 text-white border border-white/10 flex items-center justify-center text-xs font-bold overflow-hidden"
                  >
                    {user.image ? (
                      <img src={user.image} alt={user.name} className="h-full w-full object-cover" />
                    ) : (
                      initials
                    )}
                  </button>

                  {isUserMenuOpen && (
                    <div className="absolute right-0 top-12 w-56 rounded-2xl border border-white/10 bg-[#0b1329]/95 p-2 shadow-2xl backdrop-blur-md">
                      <div className="border-b border-white/10 px-3 py-2 text-xs text-zinc-400 truncate">
                        {user.email}
                      </div>
                      <div className="py-1">
                        {userMenuItems.map((item) => {
                          const Icon = item.icon;
                          return (
                            <a
                              key={item.href}
                              href={item.href}
                              onClick={() => setIsUserMenuOpen(false)}
                              className="flex items-center gap-3 rounded-xl px-3 py-2 text-sm font-medium text-zinc-300 transition-colors hover:bg-white/10 hover:text-white"
                            >
                              <Icon className="h-4 w-4" aria-hidden="true" />
                              {item.label}
                            </a>
                          );
                        })}
                      </div>
                      <div className="border-t border-white/10 pt-1">
                        <button
                          type="button"
                          onClick={handleSignOut}
                          className="w-full flex items-center gap-3 rounded-xl px-3 py-2 text-sm font-medium text-zinc-300 hover:bg-white/10 hover:text-white"
                        >
                          <LogOut className="h-4 w-4" aria-hidden="true" />
                          Sign Out
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <a
                  href="/login"
                  className="inline-flex items-center justify-center h-9 rounded-full bg-gradient-to-r from-orange-500 to-amber-500 hover:from-orange-400 hover:to-amber-400 text-white text-xs font-bold tracking-wide shadow-[0_0_15px_rgba(249,115,22,0.4)] px-6 transition-all"
                >
                  Sign In
                </a>
              )}
            </div>

            <button
              type="button"
              onClick={() => setIsMobileMenuOpen((o) => !o)}
              aria-label={isMobileMenuOpen ? 'Close navigation menu' : 'Open navigation menu'}
              aria-expanded={isMobileMenuOpen}
              className="md:hidden h-9 w-9 flex items-center justify-center text-zinc-300 hover:text-white hover:bg-white/10 rounded-full"
            >
              {isMobileMenuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
            </button>
          </div>
        </div>
      </header>

      {isMobileMenuOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/70 backdrop-blur-md pt-20 px-4 md:hidden overflow-y-auto"
          onClick={() => setIsMobileMenuOpen(false)}
        >
          <div
            className="w-full max-w-sm mx-auto rounded-3xl border border-white/15 bg-[#0b1329]/95 backdrop-blur-xl p-5 shadow-2xl space-y-5"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="space-y-1">
              <p className="px-3 text-[10px] font-bold uppercase tracking-widest text-zinc-500 mb-2">
                Navigation
              </p>
              <a
                href="/search"
                className="flex items-center justify-between px-3.5 py-3 rounded-2xl bg-white/[0.03] hover:bg-white/[0.08] border border-white/5"
              >
                <div className="flex items-center gap-3">
                  <div className="w-8 h-8 rounded-xl bg-orange-500/10 border border-orange-500/20 flex items-center justify-center text-orange-400">
                    <TrendingUp className="w-4 h-4" />
                  </div>
                  <div>
                    <span className="text-base font-bold text-white">Prices</span>
                    <p className="text-[11px] text-zinc-400">Search 50,000+ cards &amp; market sales</p>
                  </div>
                </div>
                <ChevronRight className="w-4 h-4 text-zinc-500" />
              </a>

              <a
                href="/decks"
                className="flex items-center justify-between px-3.5 py-3 rounded-2xl bg-white/[0.03] hover:bg-white/[0.08] border border-white/5"
              >
                <div className="flex items-center gap-3">
                  <div className="w-8 h-8 rounded-xl bg-amber-500/10 border border-amber-500/20 flex items-center justify-center text-amber-400">
                    <Layers className="w-4 h-4" />
                  </div>
                  <div>
                    <span className="text-base font-bold text-white">Decks</span>
                    <p className="text-[11px] text-zinc-400">Tournament decklists &amp; meta tiers</p>
                  </div>
                </div>
                <ChevronRight className="w-4 h-4 text-zinc-500" />
              </a>

              <a
                href="/artists"
                className="flex items-center justify-between px-3.5 py-3 rounded-2xl bg-white/[0.03] hover:bg-white/[0.08] border border-white/5"
              >
                <div className="flex items-center gap-3">
                  <div className="w-8 h-8 rounded-xl bg-purple-500/10 border border-purple-500/20 flex items-center justify-center text-purple-400">
                    <Palette className="w-4 h-4" />
                  </div>
                  <div>
                    <span className="text-base font-bold text-white">Artists</span>
                    <p className="text-[11px] text-zinc-400">Illustrators &amp; signature artwork</p>
                  </div>
                </div>
                <ChevronRight className="w-4 h-4 text-zinc-500" />
              </a>
            </div>

            <div className="h-px bg-white/10" />

            <div className="space-y-3">
              <div className="flex items-center justify-between px-1">
                <span className="text-xs font-semibold text-zinc-400">Currency</span>
                <CurrencyToggle />
              </div>

              {user ? (
                <div className="space-y-2 pt-2 border-t border-white/5">
                  <div className="px-2 text-xs text-zinc-400 truncate">
                    Signed in as <strong className="text-white">{user.email}</strong>
                  </div>
                  <div className="grid grid-cols-3 gap-1.5 pt-1">
                    {userMenuItems.map((item) => {
                      const Icon = item.icon;
                      return (
                        <a
                          key={item.href}
                          href={item.href}
                          className="flex items-center gap-1.5 px-2.5 py-2 rounded-xl bg-white/[0.02] hover:bg-white/10 text-xs font-medium text-zinc-300"
                        >
                          <Icon className="w-3.5 h-3.5 text-zinc-400" />
                          <span>{item.label}</span>
                        </a>
                      );
                    })}
                  </div>
                  <button
                    type="button"
                    onClick={handleSignOut}
                    className="w-full flex items-center justify-center gap-2 px-3 py-2.5 rounded-xl bg-red-500/10 border border-red-500/20 text-xs font-bold text-red-300"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    Sign Out
                  </button>
                </div>
              ) : (
                <a
                  href="/login"
                  className="block w-full text-center rounded-2xl bg-gradient-to-r from-orange-500 to-amber-500 text-white font-bold tracking-wide py-3"
                >
                  Sign In
                </a>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
