import { Link, useRouteContext } from "@tanstack/react-router";
import { ChevronsUpDownIcon, LogOutIcon, SunMoonIcon, UserRoundIcon } from "lucide-react";
import { useState } from "react";

import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "@/components/ui/sidebar";
import { Skeleton } from "@/components/ui/skeleton";
import { useMe } from "@/features/account/me";
import { initials } from "@/lib/initials";
import { setThemePreference, useTheme, type ThemePreference } from "@/lib/theme";

function isThemePreference(value: string): value is ThemePreference {
  return value === "light" || value === "dark" || value === "system";
}

export function UserMenu() {
  const me = useMe();
  const { session } = useRouteContext({ from: "__root__" });
  const { preference } = useTheme();
  const [signingOut, setSigningOut] = useState(false);

  const name = me.data?.fullName ?? "";
  const email = me.data?.email ?? "";

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <SidebarMenuButton size="lg" className="data-[state=open]:bg-sidebar-accent">
              <Avatar size="sm" aria-hidden>
                <AvatarFallback>{name ? initials(name) : ""}</AvatarFallback>
              </Avatar>
              {/* Hidden prefix, then the visible text (WCAG 2.5.3). */}
              <span className="sr-only">Account:</span>{" "}
              <span className="flex min-w-0 flex-1 flex-col text-left leading-tight">
                {me.isPending ? (
                  <>
                    <Skeleton className="h-3.5 w-24" />
                    <Skeleton className="mt-1 h-3 w-32" />
                  </>
                ) : (
                  <>
                    <span className="truncate text-sm font-medium">{name || "Your account"}</span>{" "}
                    <span className="truncate text-xs text-muted-foreground">{email}</span>
                  </>
                )}
              </span>
              <ChevronsUpDownIcon className="ml-auto" />
            </SidebarMenuButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            side="top"
            align="start"
            className="w-(--radix-dropdown-menu-trigger-width) min-w-56"
          >
            {email && (
              <>
                <DropdownMenuLabel className="truncate font-normal text-muted-foreground">
                  {email}
                </DropdownMenuLabel>
                <DropdownMenuSeparator />
              </>
            )}
            <DropdownMenuItem asChild>
              <Link to="/account/profile">
                <UserRoundIcon />
                Your account
              </Link>
            </DropdownMenuItem>
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>
                <SunMoonIcon />
                Theme
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent>
                <DropdownMenuRadioGroup
                  value={preference}
                  onValueChange={(value) => {
                    if (isThemePreference(value)) setThemePreference(value);
                  }}
                >
                  <DropdownMenuRadioItem value="light">Light</DropdownMenuRadioItem>
                  <DropdownMenuRadioItem value="dark">Dark</DropdownMenuRadioItem>
                  <DropdownMenuRadioItem value="system">System</DropdownMenuRadioItem>
                </DropdownMenuRadioGroup>
              </DropdownMenuSubContent>
            </DropdownMenuSub>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              disabled={signingOut}
              onSelect={() => {
                setSigningOut(true);
                void session.logout();
              }}
            >
              <LogOutIcon />
              {signingOut ? "Signing out…" : "Sign out"}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}
