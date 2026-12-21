import { type CookieOptions, type Request } from "express";
import { env } from "../../config/env";
import { type RequestMetadata } from "./auth.service";

export const REFRESH_COOKIE_NAME = "refreshToken";

export const REFRESH_COOKIE_OPTIONS: CookieOptions = {
  httpOnly: true,
  secure: env.NODE_ENV === "production",
  sameSite: "strict",
  maxAge: env.JWT_REFRESH_EXPIRES_IN_DAYS * 24 * 60 * 60 * 1000,
  path: "/api/v1/auth", // Cookie is only sent to auth endpoints
};

/** The device details stored on a session row. */
export function extractRequestMetadata(req: Request): RequestMetadata {
  return {
    userAgent: (req.headers["user-agent"] as string) ?? null,
    ipAddress: req.ip ?? req.socket.remoteAddress ?? null,
  };
}
