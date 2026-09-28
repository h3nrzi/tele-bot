import { and, desc, eq, sql } from "drizzle-orm";
import { inject, injectable } from "tsyringe";
import type { DbClient } from "@/core/database/client";
import { TOKENS } from "@/core/di/tokens";
import { backupActionAudits, backupAttempts, type BackupAttempt } from "./backup-attempt.schema";
import { parseAdminIds } from "@/bot/middleware/admin.middleware";
import { backupDeliveries, backupDeliveryFiles } from "./backup-delivery.schema";

export interface CompletedBackup {
	artifactBytes: number;
	artifactSha256: string;
	manifestSha256: string;
	keyFingerprint: string;
	manifest: unknown;
}

export interface BackupAttemptRepository {
	withRecoveryLock<T>(action: () => Promise<T>): Promise<T>;
	requestManual(actor: bigint): Promise<{ attempt: BackupAttempt; created: boolean }>;
	find(id: string): Promise<BackupAttempt | null>;
	active(): Promise<BackupAttempt | null>;
	interrupted(): Promise<BackupAttempt[]>;
	lastSuccess(): Promise<BackupAttempt | null>;
	lastFailure(): Promise<BackupAttempt | null>;
	completed(): Promise<BackupAttempt[]>;
	markUnavailable(id: string): Promise<void>;
	succeed(id: string, result: CompletedBackup): Promise<void>;
	fail(id: string, failureCode: string): Promise<void>;
}

@injectable()
export class DrizzleBackupAttemptRepository implements BackupAttemptRepository {
	constructor(@inject(TOKENS.DbClient) private readonly db: DbClient) {}

	public async withRecoveryLock<T>(action: () => Promise<T>): Promise<T> {
		return this.db.transaction(async (tx) => {
			await tx.execute(sql`SELECT pg_advisory_xact_lock(724802130149001::bigint)`);
			return action();
		});
	}

	public async requestManual(actor: bigint): Promise<{ attempt: BackupAttempt; created: boolean }> {
		for (let retry = 0; retry < 3; retry++) {
			const result = await this.db.transaction(async (tx) => {
				const [created] = await tx
					.insert(backupAttempts)
					.values({ requestedByAdminTelegramId: actor })
					.onConflictDoNothing()
					.returning();
				const [active] = created
					? [created]
					: await tx.select().from(backupAttempts).where(eq(backupAttempts.state, "active")).limit(1);
				if (!active) return null;
				await tx.insert(backupActionAudits).values({
					actorAdminTelegramId: actor,
					action: "backup_now",
					outcome: created ? "started" : "already_active",
					attemptId: active.id,
				});
				return { attempt: active, created: !!created };
			});
			if (result) return result;
		}
		throw new Error("Active backup attempt is unavailable");
	}

	public async active(): Promise<BackupAttempt | null> {
		const [attempt] = await this.db.select().from(backupAttempts).where(eq(backupAttempts.state, "active")).limit(1);
		return attempt ?? null;
	}

	public async interrupted(): Promise<BackupAttempt[]> {
		return this.db
			.select()
			.from(backupAttempts)
			.where(
				and(
					eq(backupAttempts.state, "failed"),
					sql`${backupAttempts.failureCode} IN ('interrupted', 'coordination_lost')`,
				),
			);
	}

	public async find(id: string): Promise<BackupAttempt | null> {
		const [attempt] = await this.db.select().from(backupAttempts).where(eq(backupAttempts.id, id)).limit(1);
		return attempt ?? null;
	}

	public async lastSuccess(): Promise<BackupAttempt | null> {
		const [attempt] = await this.db
			.select()
			.from(backupAttempts)
			.where(eq(backupAttempts.state, "succeeded"))
			.orderBy(desc(backupAttempts.completedAt))
			.limit(1);
		return attempt ?? null;
	}

	public async lastFailure(): Promise<BackupAttempt | null> {
		const [attempt] = await this.db
			.select()
			.from(backupAttempts)
			.where(eq(backupAttempts.state, "failed"))
			.orderBy(desc(backupAttempts.completedAt))
			.limit(1);
		return attempt ?? null;
	}

	public async completed(): Promise<BackupAttempt[]> {
		return this.db.select().from(backupAttempts).where(eq(backupAttempts.state, "succeeded"));
	}

	public async markUnavailable(id: string): Promise<void> {
		await this.db
			.update(backupAttempts)
			.set({ artifactAvailable: false })
			.where(and(eq(backupAttempts.id, id), eq(backupAttempts.state, "succeeded")));
	}

	public async succeed(id: string, result: CompletedBackup): Promise<void> {
		const manifest = result.manifest as { files?: { name: string }[] };
		const names = [...(manifest.files?.map((file) => file.name) ?? []), `${id}.manifest.json`];
		if (
			names.length < 2 ||
			new Set(names).size !== names.length ||
			names.some((name) => !/^[a-zA-Z0-9._-]+$/.test(name))
		) {
			throw new Error("Invalid backup delivery files");
		}
		await this.db.transaction(async (tx) => {
			const rows = await tx
				.update(backupAttempts)
				.set({
					state: "succeeded",
					completedAt: new Date(),
					artifactAvailable: true,
					artifactBytes: result.artifactBytes,
					artifactSha256: result.artifactSha256,
					manifestSha256: result.manifestSha256,
					keyFingerprint: result.keyFingerprint,
					manifest: result.manifest,
				})
				.where(and(eq(backupAttempts.id, id), eq(backupAttempts.state, "active")))
				.returning({ id: backupAttempts.id });
			if (rows.length !== 1) throw new Error("Backup attempt could not be finalized");
			for (const adminId of parseAdminIds(process.env.ADMIN_IDS)) {
				await tx.insert(backupDeliveries).values({ backupId: id, adminTelegramId: adminId });
				await tx.insert(backupDeliveryFiles).values(
					names.map((name, position) => ({
						backupId: id,
						adminTelegramId: adminId,
						name,
						position,
					})),
				);
			}
		});
	}

	public async fail(id: string, failureCode: string): Promise<void> {
		await this.db
			.update(backupAttempts)
			.set({
				state: "failed",
				completedAt: new Date(),
				failureCode,
			})
			.where(and(eq(backupAttempts.id, id), eq(backupAttempts.state, "active")));
	}
}
