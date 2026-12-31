import {
  CreditCard,
  Home,
  GitBranch,
  LayoutGrid,
  LifeBuoy,
  type LucideIcon,
  LogOut,
  Network,
  Settings,
  ShieldCheck,
  Ticket,
  Users,
} from "lucide-react";

export interface NavItem {
  label: string;
  href: string;
  icon: LucideIcon;
}

export interface NavGroup {
  label?: string;
  items: NavItem[];
}

/** Active-workspace id key (docs/architecture/state-management.md). */
export const ACTIVE_WORKSPACE_KEY = "bump_active_workspace_id";

/**
 * Main sidebar primary nav (docs/components/sidebar.md).
 * Folders + Recents are appended dynamically from the data layer.
 */
export const PRIMARY_NAV: NavItem[] = [
  { label: "Home", href: "/dashboard", icon: Home },
  { label: "All projects", href: "/projects", icon: LayoutGrid },
];

/**
 * User avatar menu (docs/components/topbar.md, auth/UserProfile).
 * Social/media entries are intentionally absent (client_requirements §5.19, §8).
 */
export const USER_MENU: NavItem[] = [
  { label: "Build", href: "/dashboard", icon: Home },
  { label: "My Apps", href: "/projects", icon: LayoutGrid },
  { label: "Settings", href: "/settings", icon: Settings },
  { label: "Billing", href: "/billing", icon: CreditCard },
  { label: "Support", href: "/support", icon: LifeBuoy },
  { label: "My Tickets", href: "/my-tickets", icon: Ticket },
];

export const USER_MENU_SIGN_OUT: NavItem = { label: "Log out", href: "/auth/logout", icon: LogOut };

/** Settings rail groups (docs/components/sidebar.md — SettingsSidebar). */
export const SETTINGS_NAV: NavGroup[] = [
  {
    label: "Workspace",
    items: [
      { label: "Workspace", href: "/settings/workspace", icon: Settings },
      { label: "Members", href: "/settings/members", icon: Users },
      { label: "Connectors", href: "/settings/connectors", icon: Network },
      { label: "Git", href: "/settings/git", icon: GitBranch },
      { label: "Plan & Billing", href: "/settings/billing", icon: CreditCard },
      { label: "Privacy & Security", href: "/settings/privacy", icon: ShieldCheck },
    ],
  },
  {
    label: "Account",
    items: [{ label: "Account Settings", href: "/settings/account", icon: Settings }],
  },
];
