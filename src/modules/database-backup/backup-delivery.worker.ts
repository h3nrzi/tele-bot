import { createReadStream } from "node:fs";
import { access } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { InputFile, type Api } from "grammy";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import type { DbClient } from "@/core/database/client";
import { parseAdminIds } from "@/bot/middleware/admin.middleware";
import { backupAttempts } from "./backup-attempt.schema";
import { backupDeliveries, backupDeliveryFiles, backupUploadFence } from "./backup-delivery.schema";

export interface BackupFileSender {
	send(adminId: bigint, filePath: string, filename: string, signal: AbortSignal): Promise<bigint>;
}

export class TelegramBackupFileSender implements BackupFileSender {
	constructor(private readonly api: Api) {}

	public async send(adminId: bigint, filePath: string, filename: string, signal: AbortSignal): Promise<bigint> {
		const message = await this.api.sendDocument(
			Number(adminId),
			new InputFile(() => createReadStream(filePath), filename),
			{},
			signal as unknown as Parameters<Api["sendDocument"]>[3],
		);
		return BigInt(message.message_id);
	}
}

/** The advisory transaction lock is held through the upload and its confirmation. */
export class BackupDeliveryWorker {
	private timer: ReturnType<typeof setInterval> | null = null;
	private running: Promise<void> | null = null;
	private stopped = false;
	private uploadController: AbortController | null = null;

	constructor(
		private readonly db: DbClient,
		private readonly sender: BackupFileSender,
		private readonly directory: string,
		private readonly adminIds: () => Set<bigint> = () => parseAdminIds(process.env.ADMIN_IDS),
		private readonly timeoutMs = 120_000,
	) {}

	public start(): void {
		if (this.timer) return;
		this.stopped = false;
		this.timer = setInterval(() => void this.tick(), 1000);
		void this.tick();
	}

	public async stop(): Promise<void> {
		this.stopped = true;
		this.uploadController?.abort();
		if (this.timer) clearInterval(this.timer);
		this.timer = null;
		await this.running;
	}

	public tick(): Promise<void> {
		if (this.stopped) return Promise.resolve();
		if (this.running) return this.running;
		const task = this.deliverOne().catch(() => {
			console.error("Backup delivery coordination unavailable");
		});
		this.running = task;
		void task.finally(() => {
			if (this.running === task) this.running = null;
		});
		return task;
	}

	private async deliverOne(): Promise<void> {
		// The committed fence survives loss of the advisory-lock connection. Its lease
		// exceeds the maximum upload duration, so a replacement cannot overlap it.
		const owner = randomUUID();
		await this.db
			.insert(backupUploadFence)
			.values({ id: 1, expiresAt: new Date(0) })
			.onConflictDoNothing();
		const [claimed] = await this.db
			.update(backupUploadFence)
			.set({ owner, expiresAt: sql`now() + ${this.timeoutMs + 30_000} * interval '1 millisecond'` })
			.where(and(eq(backupUploadFence.id, 1), sql`${backupUploadFence.expiresAt} < now()`))
			.returning({ id: backupUploadFence.id });
		if (!claimed) return;
		try {
			await this.deliverClaimed();
		} finally {
			await this.db
				.update(backupUploadFence)
				.set({ owner: null, expiresAt: new Date(0) })
				.where(eq(backupUploadFence.owner, owner));
		}
	}

	private async deliverClaimed(): Promise<void> {
		await this.db.transaction(async (tx) => {
			await tx.execute(sql`SELECT pg_advisory_xact_lock(724802130149002::bigint)`);
			for (const delivery of await tx.select().from(backupDeliveries)) {
				if (delivery.state !== "pending" && delivery.state !== "failed") continue;
				if (!this.adminIds().has(delivery.adminTelegramId)) {
					await tx
						.update(backupDeliveries)
						.set({ state: "cancelled", failureCode: "authorization_removed" })
						.where(
							and(
								eq(backupDeliveries.backupId, delivery.backupId),
								eq(backupDeliveries.adminTelegramId, delivery.adminTelegramId),
							),
						);
				}
			}
			const [next] = await tx
				.select({ delivery: backupDeliveries, file: backupDeliveryFiles })
				.from(backupDeliveries)
				.innerJoin(
					backupDeliveryFiles,
					and(
						eq(backupDeliveries.backupId, backupDeliveryFiles.backupId),
						eq(backupDeliveries.adminTelegramId, backupDeliveryFiles.adminTelegramId),
					),
				)
				.innerJoin(backupAttempts, eq(backupAttempts.id, backupDeliveries.backupId))
				.where(
					and(
						eq(backupDeliveries.state, "pending"),
						eq(backupAttempts.artifactAvailable, true),
						isNull(backupDeliveryFiles.confirmedAt),
					),
				)
				.orderBy(
					asc(backupAttempts.completedAt),
					asc(backupDeliveries.adminTelegramId),
					asc(backupDeliveryFiles.position),
				)
				.limit(1);
			if (!next) return;
			const { delivery, file } = next;
			const key = and(
				eq(backupDeliveries.backupId, delivery.backupId),
				eq(backupDeliveries.adminTelegramId, delivery.adminTelegramId),
			);
			const fileKey = and(
				eq(backupDeliveryFiles.backupId, file.backupId),
				eq(backupDeliveryFiles.adminTelegramId, file.adminTelegramId),
				eq(backupDeliveryFiles.name, file.name),
			);
			if (!this.adminIds().has(delivery.adminTelegramId)) {
				await tx.update(backupDeliveries).set({ state: "cancelled", failureCode: "authorization_removed" }).where(key);
				return;
			}
			const now = new Date();
			await tx
				.update(backupDeliveries)
				.set({ startedAt: delivery.startedAt ?? now, lastAttemptAt: now })
				.where(key);
			await tx.update(backupDeliveryFiles).set({ lastAttemptAt: now }).where(fileKey);
			const filename = path.basename(file.name);
			let failureCode: string | null = null;
			let messageId: bigint | null = null;
			if (filename !== file.name) failureCode = "invalid_filename";
			else {
				const filePath = path.join(this.directory, filename);
				const controller = new AbortController();
				this.uploadController = controller;
				const timeout = setTimeout(() => controller.abort(), this.timeoutMs);
				try {
					await access(filePath);
					// Authorization is checked again immediately before this external effect.
					if (!this.adminIds().has(delivery.adminTelegramId)) failureCode = "authorization_removed";
					else messageId = await this.sender.send(delivery.adminTelegramId, filePath, filename, controller.signal);
				} catch {
					failureCode = controller.signal.aborted ? "timeout" : "send_failed";
				} finally {
					clearTimeout(timeout);
					this.uploadController = null;
				}
			}
			if (failureCode) {
				await tx.update(backupDeliveryFiles).set({ failureCode }).where(fileKey);
				await tx
					.update(backupDeliveries)
					.set({ state: failureCode === "authorization_removed" ? "cancelled" : "failed", failureCode })
					.where(key);
				return;
			}
			await tx
				.update(backupDeliveryFiles)
				.set({ confirmedAt: new Date(), telegramMessageId: messageId, failureCode: null })
				.where(fileKey);
			const [remaining] = await tx
				.select({ name: backupDeliveryFiles.name })
				.from(backupDeliveryFiles)
				.where(
					and(
						eq(backupDeliveryFiles.backupId, file.backupId),
						eq(backupDeliveryFiles.adminTelegramId, file.adminTelegramId),
						isNull(backupDeliveryFiles.confirmedAt),
					),
				)
				.limit(1);
			if (!remaining)
				await tx
					.update(backupDeliveries)
					.set({ state: "complete", completedAt: new Date(), failureCode: null })
					.where(key);
		});
	}
}
