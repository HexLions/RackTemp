import { useEffect, useRef } from "react";
import { NavLink, Outlet, useLocation } from "react-router-dom";

const SECTIONS = [
  { to: "/settings/account", label: "Account" },
  { to: "/settings/users", label: "Users" },
  { to: "/settings/notifications", label: "Notifications" },
  { to: "/settings/integrations", label: "Integrations" },
  { to: "/settings/network", label: "Network" },
  { to: "/settings/updates", label: "Updates" },
  { to: "/settings/firmware", label: "Sensor firmware" },
  { to: "/settings/backup", label: "Backup" },
];

export default function SettingsLayout() {
  const { pathname } = useLocation();
  const navRef = useRef<HTMLElement>(null);

  // On a phone the sections are a sideways-scrolling bar: keep the current one in view.
  useEffect(() => {
    const nav = navRef.current;
    const active = nav?.querySelector<HTMLElement>("a.active");
    if (!nav || !active) return;
    const offset = active.getBoundingClientRect().left - nav.getBoundingClientRect().left;
    nav.scrollLeft += offset - (nav.clientWidth - active.offsetWidth) / 2;
  }, [pathname]);

  return (
    <div>
      <div className="page-header">
        <div>
          <h1>Settings</h1>
          <p className="page-sub">Account, notifications, integrations, network, updates, firmware and backup.</p>
        </div>
      </div>

      <div className="settings-layout">
        <nav className="settings-sidebar" ref={navRef}>
          {SECTIONS.map((s) => (
            <NavLink key={s.to} to={s.to}>
              {s.label}
            </NavLink>
          ))}
        </nav>
        <div className="settings-content">
          <Outlet />
        </div>
      </div>
    </div>
  );
}
