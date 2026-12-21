import { type Request, type Response } from "express";
import { type PaginationQuery } from "../../lib/pagination";
import { securityEventService } from "../security-events/security-event.service";
import { type ChangePasswordInput, type UpdateProfileInput } from "./user.schema";
import { userService, UserService } from "./user.service";
import { assertRecentlyAuthenticated } from "../auth/reauth";
import { emailChangeService } from "./email-change.service";
import { type ChangeEmailInput } from "./user.schema";
import {
  REFRESH_COOKIE_NAME,
  REFRESH_COOKIE_OPTIONS,
  extractRequestMetadata,
} from "../auth/refresh-cookie";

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
    const result = await this.service.changePassword(req.user!.id, body, {
      mfaVerified: req.auth?.mfaVerified === true,
      meta: extractRequestMetadata(req),
    });
    // Replaces this browser's refresh cookie; every other session is signed out.
    res.cookie(REFRESH_COOKIE_NAME, result.rawRefreshToken, REFRESH_COOKIE_OPTIONS);
    res.status(200).json({
      status: "success",
      message: "Password changed. Other sessions were signed out.",
      data: { accessToken: result.accessToken },
    });
  }

  async listSessions(req: Request, res: Response): Promise<void> {
    const sessions = await this.service.listSessions(req.user!.id, req.auth?.sessionFamilyId);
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
    const revokedCount = await this.service.revokeOtherSessions(req.user!.id, {
      familyId: req.auth?.sessionFamilyId,
      refreshToken: bodyToken ?? cookieToken,
    });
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

  async changeEmail(req: Request, res: Response): Promise<void> {
    const { newEmail, currentPassword } = req.body as ChangeEmailInput;
    await assertRecentlyAuthenticated(req, currentPassword);
    const data = await emailChangeService.request(req.user!.id, newEmail);
    res.status(202).json({
      status: "success",
      message: "Check the new address for a confirmation link. Your email changes when you use it.",
      data,
    });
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
