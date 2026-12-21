import { Request, Response } from "express";
import { healthService, HealthService, type ReadinessFailureReason } from "./health.service";

const NOT_READY_DETAIL: Record<ReadinessFailureReason, string> = {
  shutting_down: "This instance is shutting down.",
  event_loop_saturated: "This instance is overloaded.",
  dependency_unavailable: "A required dependency (database or cache) is unavailable.",
};

export class HealthController {
  constructor(private readonly service: HealthService = healthService) {}

  /**
   * Kubernetes Liveness Probe handler.
   * Returns 200 OK as long as the process is alive and event loop is responsive.
   */
  getLive = async (_req: Request, res: Response): Promise<void> => {
    const result = await this.service.checkLiveness();
    res.status(200).json(result);
  };

  /**
   * Kubernetes Readiness Probe handler.
   * Returns 503 while shutting down or when this replica's event loop is saturated.
   * Dependency status (PostgreSQL, Redis) is reported in the body; it only gates
   * readiness when READINESS_REQUIRE_DEPENDENCIES=true (see HealthService).
   */
  getReady = async (_req: Request, res: Response): Promise<void> => {
    const result = await this.service.checkReadiness();
    if (result.status === "ready") {
      res.status(200).json(result);
      return;
    }
    // RFC 9457 like every other error, with the probe's findings as extension members.
    // `status` is the HTTP status here; the readiness state is `readiness`.
    const { status: readiness, ...findings } = result;
    res
      .status(503)
      .setHeader("Content-Type", "application/problem+json")
      .json({
        type: "about:blank",
        title: "Service Unavailable",
        status: 503,
        detail: NOT_READY_DETAIL[result.reason ?? "dependency_unavailable"],
        code: "NOT_READY",
        readiness,
        ...findings,
      });
  };

  /**
   * Backward-compatible shallow health check.
   */
  getShallow = (_req: Request, res: Response): void => {
    res.status(200).json({
      status: "healthy",
      timestamp: new Date().toISOString(),
    });
  };
}

export const healthController = new HealthController();
