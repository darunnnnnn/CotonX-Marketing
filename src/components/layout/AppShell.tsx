import { Outlet, useLocation } from "react-router";
import { Sidebar } from "./Sidebar";
import { TopBar } from "./TopBar";
import { AskFab } from "./AskFab";
import { navigation, isGroup } from "./navigation";
import { Guard } from "../../routes/Guard";
import "./app-shell.css";

/**
 * The title for a path, matching the deepest nav entry that path sits under.
 *
 * Prefix matching rather than equality, so a detail or editor route
 * (/broadcasts/new, /campaigns/:id) is still titled by the section it belongs
 * to instead of falling back to the dashboard. Longest match wins, or
 * /campaigns would claim /campaigns/templates.
 */
function titleFor(pathname: string): string {
  const under = (to: string) => to === pathname || (to !== "/" && pathname.startsWith(`${to}/`));

  let best: { depth: number; title: string } | null = null;
  const consider = (to: string, title: string) => {
    if (!under(to)) return;
    if (!best || to.length > best.depth) best = { depth: to.length, title };
  };

  for (const item of navigation) {
    if (isGroup(item)) {
      for (const child of item.children) consider(child.to, `${item.label} — ${child.label}`);
    } else {
      consider(item.to, item.label === "Dashboard" ? "Marketing Dashboard" : item.label);
    }
  }

  return best ? (best as { title: string }).title : "Marketing Dashboard";
}

export function AppShell() {
  const { pathname } = useLocation();

  return (
    <Guard>
    <div className="app-shell">
      <Sidebar />
      <div className="app-shell__main">
        <TopBar title={titleFor(pathname)} notifications={0} />
        <div className="app-shell__content">
          <Outlet />
        </div>
      </div>
      <AskFab />
    </div>
    </Guard>
  );
}
