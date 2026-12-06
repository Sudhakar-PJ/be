import { type Request, type Response } from "express";
import { type PaginationQuery } from "../../lib/pagination";
import { securityEventService } from "../security-events/security-event.service";
import { type ChangePasswordInput, type UpdateProfileInput } from "./user.schema";
import { userService, UserService } from "./user.service";
import { assertRecentlyAuthenticated } from "../auth/reauth";

export class UserController {
  constructor(private readonly service: UserService = userService) {}

  async getMe(req: Request, res: Response): Promise<void> {
    const profile = await this.service.getProfile(req.user!.id);
    res.status(200).json({
      status: "success",
      data: { user: profile },
    });
  }

  async updateMe(req: Request, res: Response): Promise<void> {
    const body = req.body as UpdateProfileInput;
    const profile = await this.service.updateProfile(req.user!.id, body);
    res.status(200).json({
      status: "success",
      data: { user: profile },
    });
  }

  async changePassword(req: Request, res: Response): Promise<void> {
    const body = req.body as ChangePasswordInput;
    await this.service.changePassword(req.user!.id, body);
    res.status(200).json({
      status: "success",
      message: "Password changed successfully. Please log in again.",
    });
  }

  async listSessions(req: Request, res: Response): Promise<void> {
    const sessions = await this.service.listSessions(req.user!.id);
    res.status(200).json({
      status: "success",
      data: { sessions },
    });
  }

  async listSecurityEvents(req: Request, res: Response): Promise<void> {
    const { cursor, limit } = req.query as unknown as PaginationQuery;
    const result = await securityEventService.listForUser(req.user!.id, { cursor, limit });
    res.status(200).json({
      status: "success",
      data: { events: result.items, pageInfo: result.pageInfo },
    });
  }

  async revokeOtherSessions(req: Request, res: Response): Promise<void> {
    const cookieToken = (req.cookies as Record<string, string> | undefined)?.refreshToken;
    const bodyToken = (req.body as { currentRefreshToken?: string } | undefined)
      ?.currentRefreshToken;
    const revokedCount = await this.service.revokeOtherSessions(
      req.user!.id,
      bodyToken ?? cookieToken,
    );
    res.status(200).json({
      status: "success",
      data: { revokedCount },
    });
  }

  async revokeSession(req: Request, res: Response): Promise<void> {
    const sessionId = req.params.id as string;
    await this.service.revokeSession(req.user!.id, sessionId);
    res.status(204).send();
  }

  async anonymizeMe(req: Request, res: Response): Promise<void> {
    const { currentPassword } = (req.body ?? {}) as { currentPassword?: string };
    await assertRecentlyAuthenticated(req, currentPassword);
    await userService.anonymizeAccount(req.user!.id);
    res.clearCookie("refreshToken", { path: "/api/v1/auth" });
    res.status(200).json({
      status: "success",
      message: "Account anonymized successfully",
    });
  }
}

export const userController = new UserController();
