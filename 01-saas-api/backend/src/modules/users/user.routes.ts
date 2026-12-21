import { Router } from "express";
import { asyncHandler } from "../../lib/asyncHandler";
import { authenticate, requireUserSession } from "../../middleware/authenticate";
import { paginationQuerySchema } from "../../lib/pagination";
import { validate } from "../../middleware/validate";
import { userController } from "./user.controller";
import {
  anonymizeAccountSchema,
  changeEmailSchema,
  changePasswordSchema,
  revokeOtherSessionsSchema,
  revokeSessionParamsSchema,
  updateProfileSchema,
} from "./user.schema";

const userRouter = Router();

userRouter.use(authenticate, requireUserSession);

userRouter.get(
  "/me",
  asyncHandler((req, res) => userController.getMe(req, res)),
);

userRouter.post(
  "/me/email",
  validate(changeEmailSchema),
  asyncHandler((req, res) => userController.changeEmail(req, res)),
);

userRouter.patch(
  "/me",
  validate(updateProfileSchema),
  asyncHandler((req, res) => userController.updateMe(req, res)),
);

userRouter.post(
  "/me/change-password",
  validate(changePasswordSchema),
  asyncHandler((req, res) => userController.changePassword(req, res)),
);

userRouter.get(
  "/me/sessions",
  asyncHandler((req, res) => userController.listSessions(req, res)),
);

// Own account activity: sign-ins, failed sign-ins, password/MFA changes, revocations.
userRouter.get(
  "/me/security-events",
  validate(paginationQuerySchema),
  asyncHandler((req, res) => userController.listSecurityEvents(req, res)),
);

// IMPORTANT: Mount /other BEFORE /:id so Express doesn't match "other" as :id
userRouter.delete(
  "/me/sessions/other",
  validate(revokeOtherSessionsSchema),
  asyncHandler((req, res) => userController.revokeOtherSessions(req, res)),
);

userRouter.delete(
  "/me/sessions/:id",
  validate(revokeSessionParamsSchema),
  asyncHandler((req, res) => userController.revokeSession(req, res)),
);

userRouter.post(
  "/me/anonymize",
  validate(anonymizeAccountSchema),
  asyncHandler((req, res) => userController.anonymizeMe(req, res)),
);

export { userRouter };
