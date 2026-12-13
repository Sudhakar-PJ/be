import { Link, useMatchRoute, useParams } from "@tanstack/react-router";
import { FolderKanbanIcon, LayoutDashboardIcon } from "lucide-react";

import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
} from "@/components/ui/sidebar";

import { UserMenu } from "./user-menu";
import { WorkspaceSwitcher } from "./workspace-switcher";

export function AppSidebar() {
  const matchRoute = useMatchRoute();
  const { workspaceId }: { workspaceId?: string } = useParams({ strict: false });
  return (
    <Sidebar collapsible="icon">
      <SidebarHeader>
        <WorkspaceSwitcher />
      </SidebarHeader>
      <SidebarContent>
        {workspaceId && (
          <SidebarGroup>
            <SidebarGroupContent>
              <nav aria-label="Main">
                <SidebarMenu>
                  <SidebarMenuItem>
                    <SidebarMenuButton
                      isActive={!!matchRoute({ to: "/w/$workspaceId", params: { workspaceId } })}
                      tooltip="Overview"
                      asChild
                    >
                      <Link to="/w/$workspaceId" params={{ workspaceId }}>
                        <LayoutDashboardIcon />
                        <span>Overview</span>
                      </Link>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                  <SidebarMenuItem>
                    <SidebarMenuButton
                      isActive={
                        !!matchRoute({
                          to: "/w/$workspaceId/projects",
                          params: { workspaceId },
                          fuzzy: true,
                        })
                      }
                      tooltip="Projects"
                      asChild
                    >
                      <Link to="/w/$workspaceId/projects" params={{ workspaceId }}>
                        <FolderKanbanIcon />
                        <span>Projects</span>
                      </Link>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                </SidebarMenu>
              </nav>
            </SidebarGroupContent>
          </SidebarGroup>
        )}
      </SidebarContent>
      <SidebarFooter>
        <UserMenu />
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  );
}
