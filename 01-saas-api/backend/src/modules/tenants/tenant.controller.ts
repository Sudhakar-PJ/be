import { type Request, type Response } from "express";
import { type TenantRole } from "../../types/express";
import {
  type CreateInvitationInput,
  type CreateTenantInput,
  type UpdateTenantInput,
} from "./tenant.schema";
import { tenantService, TenantService } from "./tenant.service";
import { withTenantTransaction } from "../../config/database";
import { createGzip } from "node:zlib";

export class TenantController {
  constructor(private readonly service: TenantService = tenantService) {}

  async create(req: Request, res: Response): Promise<void> {
    const tenant = await this.service.createWorkspace(req.user!.id, req.body as CreateTenantInput);
    res.status(201).json({ status: "success", data: { tenant } });
  }

  async list(req: Request, res: Response): Promise<void> {
    const tenants = await this.service.listWorkspaces(req.user!.id);
    res.status(200).json({ status: "success", data: { tenants } });
  }

  async getById(req: Request, res: Response): Promise<void> {
    const tenant = await this.service.getWorkspace(req.tenant!.id);
    res.status(200).json({ status: "success", data: { tenant } });
  }

  async update(req: Request, res: Response): Promise<void> {
    const tenant = await this.service.updateWorkspace(
      req.tenant!.id,
      req.body as UpdateTenantInput,
      req.user!.id,
    );
    res.status(200).json({ status: "success", data: { tenant } });
  }

  async createInvitation(req: Request, res: Response): Promise<void> {
    const result = await this.service.createInvitation(
      req.tenant!.id,
      req.user!.id,
      req.body as CreateInvitationInput,
    );
    res.status(201).json({ status: "success", data: result });
  }

  async listInvitations(req: Request, res: Response): Promise<void> {
    const invitations = await this.service.listPendingInvitations(req.tenant!.id);
    res.status(200).json({ status: "success", data: { invitations } });
  }

  async revokeInvitation(req: Request, res: Response): Promise<void> {
    await this.service.revokeInvitation(
      req.tenant!.id,
      req.params.inviteId as string,
      req.user!.id,
    );
    res.status(204).send();
  }

  async previewInvitation(req: Request, res: Response): Promise<void> {
    const preview = await this.service.previewInvitation(req.params.token as string);
    res.status(200).json({ status: "success", data: { invitation: preview } });
  }

  async acceptInvitation(req: Request, res: Response): Promise<void> {
    const result = await this.service.acceptInvitation(
      req.params.token as string,
      req.user!.id,
      req.user!.email,
    );
    res.status(200).json({ status: "success", data: result });
  }

  async listMembers(req: Request, res: Response): Promise<void> {
    const members = await this.service.listMembers(req.tenant!.id);
    res.status(200).json({ status: "success", data: { members } });
  }

  async updateMemberRole(req: Request, res: Response): Promise<void> {
    const { role } = req.body as { role: TenantRole };
    await this.service.updateMemberRole(
      req.tenant!.id,
      req.params.userId as string,
      role,
      req.user!.id,
    );
    res.status(200).json({ status: "success", message: "Member role updated" });
  }

  async removeMember(req: Request, res: Response): Promise<void> {
    await this.service.removeMember(req.tenant!.id, req.params.userId as string, req.user!.id);
    res.status(204).send();
  }

  async transferOwnership(req: Request, res: Response): Promise<void> {
    const { newOwnerId } = req.body as { newOwnerId: string };
    await this.service.transferOwnership(req.tenant!.id, req.user!.id, newOwnerId);
    res.status(200).json({ status: "success", message: "Workspace ownership transferred" });
  }

  /**
   * POST /api/v1/tenants/:id/export
   * Streams all workspace projects, tasks, and audit logs as gzip-compressed NDJSON
   * in constant-memory keyset batches (O(500) rows in RAM regardless of workspace size).
   *
   * Each batch is read in its own short transaction and written to the client
   * *outside* it. Holding one transaction for the whole export meant a slow reader
   * (TCP backpressure) left the session idle-in-transaction past the 15s limit, so
   * Postgres killed it mid-export; and a client that disconnected left `drain` pending
   * forever, leaking the pooled connection. Trade-off: batches are not one snapshot,
   * so rows written during a long export may or may not be included.
   */
  async exportWorkspace(req: Request, res: Response): Promise<void> {
    const tenantId = req.tenant!.id;
    const batchSize = 500;

    res.status(200);
    res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
    res.setHeader("Content-Encoding", "gzip");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="workspace-${tenantId}-export.ndjson.gz"`,
    );

    const gzip = createGzip();
    gzip.pipe(res);

    let aborted = false;
    const abortWaiters = new Set<() => void>();
    const onClose = (): void => {
      if (res.writableFinished) return;
      aborted = true;
      gzip.unpipe(res);
      gzip.destroy();
      for (const wake of abortWaiters) wake();
      abortWaiters.clear();
    };
    res.on("close", onClose);

    const writeChunk = (line: string): Promise<void> =>
      new Promise((resolve) => {
        if (aborted) return resolve();
        if (gzip.write(line)) return resolve();
        const done = (): void => {
          gzip.off("drain", done);
          abortWaiters.delete(done);
          resolve();
        };
        gzip.once("drain", done);
        abortWaiters.add(done);
      });

    const streamTable = async (
      entityType: "project" | "task" | "audit_log",
      tableName: "projects" | "tasks" | "audit_logs",
    ): Promise<void> => {
      let lastCreatedAt: string | null = null;
      let lastId: string | null = null;

      while (!aborted) {
        const sql: string = lastCreatedAt
          ? `SELECT *, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_ts
             FROM ${tableName}
             WHERE tenant_id = $1 AND (created_at, id) > ($2::timestamptz, $3::uuid)
             ORDER BY created_at ASC, id ASC
             LIMIT $4;`
          : `SELECT *, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_ts
             FROM ${tableName}
             WHERE tenant_id = $1
             ORDER BY created_at ASC, id ASC
             LIMIT $2;`;

        const params: unknown[] = lastCreatedAt
          ? [tenantId, lastCreatedAt, lastId, batchSize]
          : [tenantId, batchSize];

        // Short transaction: fetch one batch, release the connection, then write.
        const rows = await withTenantTransaction(tenantId, async (client) => {
          const result = await client.query<{ id: string; cursor_ts: string }>(sql, params);
          return result.rows;
        });
        if (rows.length === 0) break;

        for (const row of rows) {
          if (aborted) return;
          const { cursor_ts, ...data } = row;
          await writeChunk(`${JSON.stringify({ type: entityType, data })}
`);
          lastCreatedAt = cursor_ts;
          lastId = row.id;
        }

        if (rows.length < batchSize) break;
      }
    };

    try {
      await streamTable("project", "projects");
      await streamTable("task", "tasks");
      await streamTable("audit_log", "audit_logs");
    } catch (err) {
      // Headers are already sent; the only honest signal left is a truncated stream.
      gzip.destroy();
      res.destroy(err instanceof Error ? err : undefined);
      return;
    } finally {
      res.off("close", onClose);
    }

    if (aborted) return;

    await new Promise<void>((resolve, reject) => {
      gzip.on("error", reject);
      res.on("finish", resolve);
      res.on("close", resolve);
      gzip.end();
    });
  }
}

export const tenantController = new TenantController();
