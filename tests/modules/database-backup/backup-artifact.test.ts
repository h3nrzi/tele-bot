import { mkdtemp, mkdir, readdir, writeFile, chmod, rm, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { SystemBackupArtifactCreator } from "@/modules/database-backup/backup-artifact";

const original = { ...process.env };
const directories: string[] = [];
const keyFingerprint = createHash("sha256").update("age1test-public-key").digest("hex");
afterEach(async () => {
	for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true });
	process.env = { ...original };
});

async function harness(dumpBody: string, ageBody = "cat") {
	const root = await mkdtemp(path.join(os.tmpdir(), "backup-artifact-test-"));
	directories.push(root);
	const bin = path.join(root, "bin");
	const storage = path.join(root, "storage");
	await mkdir(bin);
	await mkdir(storage);
	for (const [name, body] of [
		["pg_dump", dumpBody],
		["age", ageBody],
	] as const) {
		const file = path.join(bin, name);
		await writeFile(
			file,
			`#!/bin/sh\nif [ "$1" = "--version" ]; then echo "${name} test-version"; exit 0; fi\n${body}\n`,
		);
		await chmod(file, 0o700);
	}
	process.env.PATH = `${bin}:${original.PATH}`;
	process.env.BACKUP_STORAGE_DIR = storage;
	process.env.BACKUP_AGE_RECIPIENT = "age1test-public-key";
	process.env.DATABASE_URL = "postgres://backup:private-password@localhost:5432/backup_test";
	process.env.BACKUP_MIN_FREE_BYTES = "1";
	return storage;
}

describe("encrypted artifact finalization", () => {
	it("accepts completed files only when the persisted manifest and both checksums agree", async () => {
		const storage = await harness("printf 'PGDMP-example'");
		const id = "00000000-0000-4000-8000-000000000011";
		const creator = new SystemBackupArtifactCreator();
		const evidence = await creator.create(id, new Date(), keyFingerprint);
		expect(await creator.verify(id, evidence)).toBe(true);
		const reordered = Object.fromEntries(Object.entries(evidence.manifest as Record<string, unknown>).reverse());
		expect(await creator.verify(id, { ...evidence, manifest: reordered })).toBe(true);
		await writeFile(path.join(storage, `${id}.age`), "altered-output");
		expect(await creator.verify(id, evidence)).toBe(false);
	});

	it("terminates an active exporter when interrupted and leaves no ciphertext", async () => {
		const storage = await harness('echo $$ > "$BACKUP_STORAGE_DIR/exporter.pid"; sleep 20; printf "PGDMP-example"');
		const creator = new SystemBackupArtifactCreator();
		const id = "00000000-0000-4000-8000-000000000012";
		const creation = creator.create(id, new Date(), keyFingerprint);
		for (let i = 0; i < 100; i++) {
			if ((await readdir(storage)).includes("exporter.pid")) break;
			await new Promise((resolve) => setTimeout(resolve, 20));
		}
		expect(await readdir(storage)).toContain("exporter.pid");
		creator.stop("interrupted");
		await expect(creation).rejects.toMatchObject({ code: "interrupted" });
		expect(await readdir(storage)).toEqual(["exporter.pid"]);
	});
	it("streams a dump through the encryption process and writes independent checksummed metadata", async () => {
		const storage = await harness("printf 'PGDMP-example'");
		const id = "00000000-0000-4000-8000-000000000001";
		const result = await new SystemBackupArtifactCreator().create(id, new Date("2026-01-01T00:00:00Z"), keyFingerprint);
		const manifest = JSON.parse(await readFile(path.join(storage, `${id}.manifest.json`), "utf8"));
		expect(manifest).toMatchObject({
			version: 1,
			backupId: id,
			createdAt: "2026-01-01T00:00:00.000Z",
			format: "pg_dump-custom-age",
			keyFingerprint,
			files: [{ name: `${id}.age`, bytes: 13, sha256: result.artifactSha256 }],
			ciphertextSha256: result.artifactSha256,
		});
		expect(await readdir(storage)).toEqual([`${id}.age`, `${id}.manifest.json`]);
		expect((await readFile(path.join(storage, `${id}.age`))).toString()).toBe("PGDMP-example");
	});

	it("removes incomplete output after exporter failure without deleting healthy files", async () => {
		const storage = await harness("printf 'incomplete'; exit 9");
		await writeFile(path.join(storage, "healthy.age"), "healthy");
		await expect(
			new SystemBackupArtifactCreator().create("00000000-0000-4000-8000-000000000002", new Date(), keyFingerprint),
		).rejects.toMatchObject({ code: "export_failed" });
		expect(await readdir(storage)).toEqual(["healthy.age"]);
	});

	it("stops an artifact that exceeds the configured size", async () => {
		const storage = await harness("printf 'PGDMP-too-large'");
		process.env.BACKUP_ARTIFACT_MAX_BYTES = "4";
		await expect(
			new SystemBackupArtifactCreator().create("00000000-0000-4000-8000-000000000003", new Date(), keyFingerprint),
		).rejects.toMatchObject({ code: "artifact_limit" });
		expect(await readdir(storage)).toEqual([]);
	});

	it("cleans output when encryption exits unsuccessfully", async () => {
		const storage = await harness("printf 'PGDMP-example'", "cat >/dev/null; exit 7");
		await expect(
			new SystemBackupArtifactCreator().create("00000000-0000-4000-8000-000000000004", new Date(), keyFingerprint),
		).rejects.toMatchObject({ code: "encryption_failed" });
		expect(await readdir(storage)).toEqual([]);
	});

	it("rejects empty ciphertext even when both processes exit successfully", async () => {
		const storage = await harness("printf 'PGDMP-example'", "cat >/dev/null");
		await expect(
			new SystemBackupArtifactCreator().create("00000000-0000-4000-8000-000000000006", new Date(), keyFingerprint),
		).rejects.toMatchObject({ code: "incomplete_output" });
		expect(await readdir(storage)).toEqual([]);
	});

	it("refuses a full directory before starting and preserves healthy artifacts", async () => {
		const storage = await harness("printf 'PGDMP-example'");
		await writeFile(path.join(storage, "healthy.age"), "healthy");
		process.env.BACKUP_DIRECTORY_MAX_BYTES = "1";
		await expect(
			new SystemBackupArtifactCreator().create("00000000-0000-4000-8000-000000000005", new Date(), keyFingerprint),
		).rejects.toMatchObject({ code: "storage_limit" });
		expect(await readdir(storage)).toEqual(["healthy.age"]);
	});

	it("classifies insufficient free space before running the exporter", async () => {
		const storage = await harness("printf 'PGDMP-example'");
		process.env.BACKUP_MIN_FREE_BYTES = String(Number.MAX_SAFE_INTEGER);
		await expect(
			new SystemBackupArtifactCreator().create("00000000-0000-4000-8000-000000000007", new Date(), keyFingerprint),
		).rejects.toMatchObject({ code: "free_space" });
		expect(await readdir(storage)).toEqual([]);
	});

	it("stops a slow creation at the configured deadline", async () => {
		const storage = await harness("sleep 3; printf 'PGDMP-example'");
		process.env.BACKUP_CREATION_TIMEOUT_MS = "100";
		await expect(
			new SystemBackupArtifactCreator().create("00000000-0000-4000-8000-000000000008", new Date(), keyFingerprint),
		).rejects.toMatchObject({ code: "timeout" });
		expect(await readdir(storage)).toEqual([]);
	});

	it("counts nested storage growth while creating and keeps unrelated files", async () => {
		const storage = await harness("sleep 3; printf 'PGDMP-example'");
		process.env.BACKUP_DIRECTORY_MAX_BYTES = "8192";
		const nested = path.join(storage, "other");
		const creation = new SystemBackupArtifactCreator().create(
			"00000000-0000-4000-8000-000000000009",
			new Date(),
			keyFingerprint,
		);
		await new Promise((resolve) => setTimeout(resolve, 200));
		await mkdir(nested);
		await writeFile(path.join(nested, "unrelated"), Buffer.alloc(65536));
		await expect(creation).rejects.toMatchObject({ code: "storage_limit" });
		expect(await readdir(storage)).toEqual(["other"]);
	});

	it("cleans its files after a manifest finalization failure", async () => {
		const storage = await harness("printf 'PGDMP-example'");
		const id = "00000000-0000-4000-8000-000000000010";
		await writeFile(path.join(storage, `${id}.manifest.json.part`), "collision");
		await writeFile(path.join(storage, "healthy.age"), "healthy");
		await expect(new SystemBackupArtifactCreator().create(id, new Date(), keyFingerprint)).rejects.toMatchObject({
			code: "finalization_failed",
		});
		expect(await readdir(storage)).toEqual(["healthy.age"]);
	});
});
