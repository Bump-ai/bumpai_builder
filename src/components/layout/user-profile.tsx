"use client";

import * as React from "react";
import Link from "next/link";
import { useUser } from "@auth0/nextjs-auth0/client";
import { BookOpen, Check, ChevronsUpDown, House, Inbox, Laptop, LifeBuoy, Settings, UserRound } from "lucide-react";
import { useTheme } from "next-themes";
import { Avatar } from "@/components/ui/avatar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  DropdownMenuPortal,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip } from "@/components/ui/tooltip";
import { useProfile } from "@/contexts/profile-context";
import { USER_MENU, USER_MENU_SIGN_OUT } from "@/lib/config/navigation";
import { PreviewCommentInbox, usePreviewInbox } from "./preview-comment-inbox";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { AccountForm } from "@/components/settings/account-form";
import { cn } from "@/lib/utils";

/**
 * Avatar dropdown in the app header (docs: auth/UserProfile, topbar.md).
 * Menu items: Build, My Apps, Settings, Billing, Support, Log out.
 * Social/media entries removed per client_requirements §5.19 / §8.
 */
export function UserProfile({ compact = false }: { compact?: boolean }) {
  const { user } = useUser();
  const { profile } = useProfile();
  const name = profile?.name || user?.name || "Your account";
  const email = profile?.email || user?.email;
  const SignOutIcon = USER_MENU_SIGN_OUT.icon;
  const { theme, setTheme } = useTheme();
  const inbox = usePreviewInbox();
  const unread = inbox.unread + inbox.invites.length;
  const [dialog, setDialog] = React.useState<"inbox" | "settings" | null>(null);
  const trigger = React.useRef<HTMLButtonElement>(null);
  const openingDialog = React.useRef(false);
  const openDialog = (next: "inbox" | "settings") => {
    openingDialog.current = true;
    setDialog(next);
    if (next === "inbox") void inbox.load();
  };
  const restoreFocus = (event: Event) => {
    event.preventDefault();
    trigger.current?.focus();
  };
  React.useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.key !== "." || event.repeat ||
          !trigger.current?.getClientRects().length || trigger.current.closest("[inert]") || document.querySelector('[role="dialog"]')) return;
      event.preventDefault();
      setDialog("settings");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <><DropdownMenu>
      <Tooltip label="Account" side={compact ? "top" : "bottom"}>
        <DropdownMenuTrigger asChild>
          <button
            ref={trigger}
            type="button"
            aria-label="Open account menu"
            className={cn("flex items-center gap-2 rounded-md text-fg-muted transition-colors hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand", compact ? "h-9 w-full px-1.5" : "p-0.5")}
          >
            <span className="relative shrink-0">
              <Avatar name={name} src={profile?.avatar || user?.picture} size={compact ? "xs" : "sm"} />
              {unread > 0 && <span className="absolute -right-0.5 -top-0.5 size-2 rounded-full bg-brand ring-2 ring-surface-1" aria-label="Unread inbox items" />}
            </span>
            {compact && <span className="min-w-0 flex-1 truncate text-left text-sm">{name}</span>}
            <ChevronsUpDown className="mr-1 size-3.5 text-fg-subtle" aria-hidden />
          </button>
        </DropdownMenuTrigger>
      </Tooltip>
      <DropdownMenuContent align={compact ? "start" : "end"} side={compact ? "top" : "bottom"} className="min-w-56 max-h-[var(--radix-dropdown-menu-content-available-height)] overflow-y-auto [&_[role=menuitem]]:py-1.5"
        onCloseAutoFocus={event => {
          if (openingDialog.current) event.preventDefault();
          openingDialog.current = false;
        }}>
        <DropdownMenuLabel className="flex flex-col gap-0.5 py-1.5">
          <span className="truncate text-sm font-semibold text-fg">{name}</span>
          {email && <span className="truncate text-xs font-normal text-fg-subtle">{email}</span>}
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        {profile?.username && (
          <DropdownMenuItem asChild>
            <Link href={`/profile/${encodeURIComponent(profile.username)}`}>
              <UserRound />
              <span className="flex-1">Profile</span>
            </Link>
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onSelect={() => openDialog("inbox")}>
          <Inbox /> <span className="flex-1">Inbox</span>
          {unread > 0 && <span aria-label={`${unread} unread`} className="rounded-full bg-brand-soft px-1.5 text-xs text-brand-text">{unread}</span>}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => openDialog("settings")}><Settings /> Account settings</DropdownMenuItem>
        <DropdownMenuSub>
          <DropdownMenuSubTrigger><Laptop /> Appearance</DropdownMenuSubTrigger>
          <DropdownMenuPortal><DropdownMenuSubContent>
            {["system", "light", "dark"].map(option => <DropdownMenuItem key={option} onSelect={() => setTheme(option)}>
              <span className="flex-1 capitalize">{option}</span>{theme === option && <Check />}
            </DropdownMenuItem>)}
          </DropdownMenuSubContent></DropdownMenuPortal>
        </DropdownMenuSub>
        <DropdownMenuSeparator />
        <DropdownMenuSub>
          <DropdownMenuSubTrigger><LifeBuoy /> Support</DropdownMenuSubTrigger>
          <DropdownMenuPortal><DropdownMenuSubContent>
            <DropdownMenuItem asChild><Link href="/support">Help center</Link></DropdownMenuItem>
            <DropdownMenuItem asChild><Link href="/my-tickets">My Tickets</Link></DropdownMenuItem>
            <DropdownMenuItem asChild><Link href="/contact">Contact</Link></DropdownMenuItem>
          </DropdownMenuSubContent></DropdownMenuPortal>
        </DropdownMenuSub>
        <DropdownMenuSub>
          <DropdownMenuSubTrigger><BookOpen /> Documentation</DropdownMenuSubTrigger>
          <DropdownMenuPortal><DropdownMenuSubContent>
            <DropdownMenuItem asChild><Link href="/docs">Documentation</Link></DropdownMenuItem>
            <DropdownMenuItem asChild><Link href="/terms">Terms</Link></DropdownMenuItem>
            <DropdownMenuItem asChild><Link href="/privacy">Privacy</Link></DropdownMenuItem>
            <DropdownMenuItem asChild><Link href="/blog">Blog</Link></DropdownMenuItem>
          </DropdownMenuSubContent></DropdownMenuPortal>
        </DropdownMenuSub>
        <DropdownMenuItem asChild><Link href="/?homepage=1" prefetch={false}><House /> Homepage</Link></DropdownMenuItem>
        {USER_MENU.filter(item => item.href === "/dashboard" || item.href === "/projects" || item.href === "/billing").map((item) => {
          const Icon = item.icon;
          return (
            <DropdownMenuItem key={item.label} asChild>
              <Link href={item.href}>
                <Icon />
                <span className="flex-1">{item.label}</span>
              </Link>
            </DropdownMenuItem>
          );
        })}
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild>
          <a href={USER_MENU_SIGN_OUT.href}>
            <SignOutIcon />
            <span className="flex-1">{USER_MENU_SIGN_OUT.label}</span>
          </a>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
    <PreviewCommentInbox inbox={inbox} open={dialog === "inbox"} onOpenChange={open => { if (!open) setDialog(null); }} onCloseAutoFocus={restoreFocus} />
    <Dialog open={dialog === "settings"} onOpenChange={open => { if (!open) setDialog(null); }}>
      <DialogContent className="max-h-[min(88dvh,740px)] max-w-2xl overflow-auto" onCloseAutoFocus={restoreFocus}>
        <DialogTitle>Account settings</DialogTitle>
        <DialogDescription>Manage your profile and account preferences.</DialogDescription>
        <AccountForm />
      </DialogContent>
    </Dialog></>
  );
}
