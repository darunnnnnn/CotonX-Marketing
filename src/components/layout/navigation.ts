import {
  BarChart3,
  CalendarClock,
  CheckCircle2,
  Database,
  Globe2,
  LayoutDashboard,
  Inbox,
  Mail,
  Megaphone,
  PhoneCall,
  Radio,
  Send,
  Settings,
  Workflow,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";

export type NavLeaf = {
  label: string;
  to: string;
  icon: LucideIcon;
  count?: number;
  /** Active only on this exact path, not on the pages under it. */
  end?: boolean;
};

export type NavGroup = {
  label: string;
  icon: LucideIcon;
  children: NavLeaf[];
};

export type NavItem = NavLeaf | NavGroup;

export const isGroup = (item: NavItem): item is NavGroup => "children" in item;

export const navigation: NavItem[] = [
  { label: "Dashboard", to: "/", icon: LayoutDashboard },
  { label: "Buyer Database", to: "/buyers/database", icon: Database },
  { label: "Segments", to: "/segments", icon: Globe2 },
  {
    label: "Sources",
    icon: Workflow,
    children: [
      { label: "Mailbox Ingest", to: "/sources/ingest", icon: Inbox },
      { label: "Email Sync", to: "/sources/email", icon: Mail },
      { label: "Apollo", to: "/sources/apollo", icon: Database },
      { label: "Imports", to: "/sources/imports", icon: Workflow },
    ],
  },
  {
    label: "Campaigns",
    icon: Megaphone,
    children: [
      { label: "Bulk Email", to: "/broadcasts", icon: Send },
      { label: "AI Calls", to: "/calls", icon: PhoneCall, end: true },
      { label: "Call Dashboard", to: "/calls/dashboard", icon: BarChart3 },
      { label: "Sequences", to: "/campaigns", icon: Megaphone },
      { label: "Templates", to: "/campaigns/templates", icon: Mail },
      { label: "Approvals", to: "/campaigns/approvals", icon: CheckCircle2 },
    ],
  },
  { label: "Schedule", to: "/schedule", icon: CalendarClock },
  { label: "Activity", to: "/activity", icon: BarChart3 },
  { label: "Channels", to: "/channels", icon: Radio },
  { label: "Settings", to: "/settings", icon: Settings },
];
