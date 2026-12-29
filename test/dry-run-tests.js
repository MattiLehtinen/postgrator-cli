import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite"; // eslint-disable-line n/no-unsupported-features/node-builtins -- node:sqlite is used by sqlite3 client
import { describe, it } from "node:test";
import migrateCommand, {
    getPendingMigrations,
} from "../lib/commands/migrate.js";
import { run } from "../lib/postgrator-cli.js";

const cliEntry = path.resolve(import.meta.dirname, "../index.js");
const migrationsPattern = path
    .resolve(import.meta.dirname, "migrations/*")
    .replaceAll(path.sep, path.posix.sep);
const conflictingPattern = path
    .resolve(import.meta.dirname, "conflicting-migrations/*")
    .replaceAll(path.sep, path.posix.sep);

async function withTempDb(callback) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "postgrator-dry-run-"));
    const dbPath = path.join(dir, "test.sqlite");
    try {
        await callback(dbPath);
    } finally {
        await fs.rm(dir, { recursive: true, force: true, maxRetries: 2 });
    }
}

function listTables(dbPath) {
    const db = new DatabaseSync(dbPath);
    try {
        return db
            .prepare(
                "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name",
            )
            .all()
            .map((row) => row.name);
    } finally {
        db.close();
    }
}

function runCli(args) {
    return spawnSync(process.execPath, [cliEntry, ...args], {
        encoding: "utf8",
    });
}

describe("postgrator-cli --dry-run", () => {
    it("previews all up migrations on a fresh sqlite3 database without mutating it and exits 1", async () => {
        await withTempDb(async (dbPath) => {
            const result = runCli([
                "--dry-run",
                "--no-config",
                "--driver",
                "sqlite3",
                "--database",
                dbPath,
                "--migration-pattern",
                migrationsPattern,
            ]);

            assert.equal(result.status, 1);
            assert.match(
                result.stdout,
                /treating database version as 0 \(dry run\)/,
            );
            assert.doesNotMatch(result.stdout, /creating it\./);
            assert.match(result.stdout, /\[up\].*001\.do\./);
            assert.match(result.stdout, /\[up\].*005\.do\./);
            assert.deepEqual(listTables(dbPath), []);
        });
    });

    it("supports bare --dry-run, positional version, max, and migrate --to grammars", async () => {
        await withTempDb(async (dbPath) => {
            const base = [
                "--no-config",
                "--driver",
                "sqlite3",
                "--database",
                dbPath,
                "--migration-pattern",
                migrationsPattern,
            ];

            const pos = runCli(["3", "--dry-run", ...base]);
            assert.equal(pos.status, 1);
            assert.match(pos.stdout, /\[up\].*003\.do\./);
            assert.doesNotMatch(pos.stdout, /004\.do\./);

            const max = runCli(["max", "--dry-run", ...base]);
            assert.equal(max.status, 1);
            assert.match(max.stdout, /\[up\].*005\.do\./);

            const sub = runCli(["migrate", "--to", "2", "--dry-run", ...base]);
            assert.equal(sub.status, 1);
            assert.match(sub.stdout, /\[up\].*002\.do\./);
            assert.doesNotMatch(sub.stdout, /003\.do\./);

            assert.deepEqual(listTables(dbPath), []);
        });
    });

    it("previews only remaining up migrations and returns exit code 0 when up to date", async () => {
        await withTempDb(async (dbPath) => {
            const base = [
                "--no-config",
                "--driver",
                "sqlite3",
                "--database",
                dbPath,
                "--migration-pattern",
                migrationsPattern,
            ];

            await run(["2", ...base]);

            const partial = runCli(["--dry-run", ...base]);
            assert.equal(partial.status, 1);
            assert.doesNotMatch(partial.stdout, /001\.do\./);
            assert.doesNotMatch(partial.stdout, /002\.do\./);
            assert.match(partial.stdout, /\[up\].*003\.do\./);

            const upToDate = runCli(["2", "--dry-run", ...base]);
            assert.equal(upToDate.status, 0);
            assert.match(upToDate.stdout, /no migrations pending/i);
        });
    });

    it("previews down migrations in descending order without reverting the database", async () => {
        await withTempDb(async (dbPath) => {
            const base = [
                "--no-config",
                "--driver",
                "sqlite3",
                "--database",
                dbPath,
                "--migration-pattern",
                migrationsPattern,
            ];

            await run(["3", ...base]);

            const down = runCli(["1", "--dry-run", ...base]);
            assert.equal(down.status, 1);
            const idx3 = down.stdout.indexOf("003.undo.");
            const idx2 = down.stdout.indexOf("002.undo.");
            assert.ok(idx3 !== -1 && idx2 !== -1 && idx3 < idx2);
            assert.match(down.stdout, /\[down\].*003\.undo\./);
            assert.match(down.stdout, /\[down\].*002\.undo\./);
            assert.doesNotMatch(down.stdout, /001\.undo\./);

            // Confirm database remained at version 3
            const db = new DatabaseSync(dbPath);
            try {
                const row = db
                    .prepare(
                        "SELECT MAX(version) AS version FROM schemaversion",
                    )
                    .get();
                assert.equal(row.version, 3);
            } finally {
                db.close();
            }
        });
    });

    it("rejects --dry-run on drop-schema", async () => {
        await withTempDb(async (dbPath) => {
            const result = runCli([
                "drop-schema",
                "--dry-run",
                "--no-config",
                "--driver",
                "sqlite3",
                "--database",
                dbPath,
            ]);
            assert.notEqual(result.status, 0);
            assert.match(result.stdout, /Unknown option: --dry-run/i);
        });
    });

    it("returns pending migrations programmatically without mutating process.exitCode", async () => {
        await withTempDb(async (dbPath) => {
            const previousExitCode = process.exitCode;
            process.exitCode = undefined;
            try {
                const pending = await run([
                    "3",
                    "--dry-run",
                    "--no-config",
                    "--driver",
                    "sqlite3",
                    "--database",
                    dbPath,
                    "--migration-pattern",
                    migrationsPattern,
                ]);
                assert.equal(pending.length, 3);
                assert.equal(pending.at(-1).version, 3);
                assert.equal(process.exitCode, undefined);
                assert.deepEqual(listTables(dbPath), []);
            } finally {
                process.exitCode = previousExitCode;
            }
        });
    });

    it("propagates conflicting migration errors under --dry-run", async () => {
        await withTempDb(async (dbPath) => {
            await assert.rejects(
                () =>
                    run([
                        "3",
                        "--dry-run",
                        "--no-config",
                        "--driver",
                        "sqlite3",
                        "--database",
                        dbPath,
                        "--migration-pattern",
                        conflictingPattern,
                    ]),
                /Two migrations found with version 2 and action do/,
            );
        });
    });

    it("does not swallow non-missing-table errors as version 0", async () => {
        const fakePostgrator = {
            on: () => {},
            getMigrations: async () => [
                { version: 1, action: "do", filename: "001.do.sql" },
            ],
            getMaxVersion: async () => 1,
            getDatabaseVersion: async () => {
                throw new Error("permission denied");
            },
            commonClient: {
                quotedSchemaTable: () => '"schemaversion"',
            },
        };

        await assert.rejects(
            () =>
                migrateCommand(fakePostgrator, {
                    to: "max",
                    migrationPattern: "migrations/*",
                    dryRun: true,
                }),
            /permission denied/,
        );
    });

    it("handles non-sequential versions and numeric strings in getPendingMigrations", () => {
        const migrations = [
            { version: 2, action: "do", filename: "002.do.sql" },
            { version: 10, action: "do", filename: "010.do.sql" },
            { version: 10, action: "undo", filename: "010.undo.sql" },
            { version: 2, action: "undo", filename: "002.undo.sql" },
        ];
        assert.deepEqual(
            getPendingMigrations(migrations, 0, "010").map((m) => m.version),
            [2, 10],
        );
        assert.deepEqual(
            getPendingMigrations(migrations, 10, "002").map((m) => m.version),
            [10],
        );
        assert.deepEqual(getPendingMigrations(migrations, 10, "10"), []);
    });
});
