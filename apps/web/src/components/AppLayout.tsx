import { NavLink, Outlet } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { ChatIcon, HistoryIcon, LogoMark, LogoutIcon, SchemaIcon } from './Icons';

const navClass = ({ isActive }: { isActive: boolean }) =>
  `flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium ${
    isActive ? 'bg-slate-800 text-white' : 'text-slate-400 hover:bg-slate-800/60 hover:text-slate-100'
  }`;

export function AppLayout() {
  const { user, logout } = useAuth();
  return (
    <div className="flex h-screen overflow-hidden">
      <aside className="flex w-60 shrink-0 flex-col bg-slate-900 px-3 py-4">
        <div className="mb-6 flex items-center gap-2 px-2">
          <LogoMark width={28} height={28} />
          <span className="text-lg font-semibold tracking-tight text-white">QueryPilot</span>
        </div>
        <nav className="space-y-1">
          <NavLink to="/" end className={navClass}>
            <ChatIcon /> Ask
          </NavLink>
          <NavLink to="/history" className={navClass}>
            <HistoryIcon /> History
          </NavLink>
          <NavLink to="/schema" className={navClass}>
            <SchemaIcon /> Schema
          </NavLink>
        </nav>
        <div className="mt-auto border-t border-slate-800 pt-3">
          <div className="px-2 pb-2">
            <p className="truncate text-sm font-medium text-slate-100">{user?.name}</p>
            <p className="truncate text-xs text-slate-400">{user?.email}</p>
          </div>
          <button type="button" onClick={logout} className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-sm text-slate-400 hover:bg-slate-800/60 hover:text-slate-100">
            <LogoutIcon /> Sign out
          </button>
        </div>
      </aside>
      <main className="flex-1 overflow-y-auto">
        <Outlet />
      </main>
    </div>
  );
}
