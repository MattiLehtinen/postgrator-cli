export const COMMAND_MIGRATE = "migrate";

function logMessage(message) {
    // Using the system default time locale/options for now
    const messagePrefix = `[${new Date().toLocaleTimeString()}]`;
    console.log(`${messagePrefix} ${message}`);
}

export const dryRunOptionDefinition = {
    name: "dry-run",
    description: "Preview pending migrations without modifying the database.",
    type: Boolean,
};

export const optionDefinitions = (defaults = {}, defaultOption = false) => [
    {
        name: "to",
        description:
            "Version number of the file to migrate to or 'max'. Default: 'max'",
        type: String,
        typeLabel: "version",
        defaultValue: defaults.to || "max",
        defaultOption,
    },
    dryRunOptionDefinition,
];

function isMissingSchemaTableError(e) {
    if (!e) {
        return false;
    }
    const code = e.code;
    if (code === "42P01" || code === "ER_NO_SUCH_TABLE") {
        return true;
    }
    const message = String(e.message || "");
    return /does not exist|doesn't exist|no such table|Invalid object name/i.test(
        message,
    );
}

/**
 * Determine which migrations would be applied to move from databaseVersion to toVersion.
 * @param {Array<{ version: number|string, action: string, filename: string }>} migrations
 * @param {number|string} databaseVersion
 * @param {number|string} toVersion
 * @returns {Array<{ version: number|string, action: string, filename: string }>}
 */
export function getPendingMigrations(migrations, databaseVersion, toVersion) {
    const current = Number(databaseVersion);
    const target = Number(toVersion);

    if (target > current) {
        return migrations
            .filter(
                (migration) =>
                    migration.action === "do" &&
                    Number(migration.version) > current &&
                    Number(migration.version) <= target,
            )
            .toSorted((a, b) => Number(a.version) - Number(b.version));
    }

    if (target < current) {
        return migrations
            .filter(
                (migration) =>
                    migration.action === "undo" &&
                    Number(migration.version) <= current &&
                    Number(migration.version) > target,
            )
            .toSorted((a, b) => Number(b.version) - Number(a.version));
    }

    return [];
}

/**
 * Gets version to migrate to as number
 * @param {string|number} to    Version or "max"
 * @param {object} postgrator
 * @returns {Promise<number>} Version to migrate to
 */
function getMigrateToVersion(to, postgrator) {
    if (to === "max") {
        return postgrator.getMaxVersion();
    }
    return Promise.resolve(to);
}

function checkMigrations(migrations, migrationPattern) {
    if (!migrations || migrations.length === 0) {
        return Promise.reject(
            new Error(`No migration files found from "${migrationPattern}"`),
        );
    }
    return Promise.resolve();
}

export default async (postgrator, { to, migrationPattern, dryRun = false }) => {
    // Postgrator events
    postgrator.on("validation-started", (migration) =>
        logMessage(`verifying checksum of migration ${migration.filename}`),
    );
    postgrator.on("migration-started", (migration) =>
        logMessage(`running ${migration.filename}`),
    );

    const migrations = await postgrator.getMigrations();
    await checkMigrations(migrations, migrationPattern);
    const toVersion = await getMigrateToVersion(to, postgrator);

    if (dryRun) {
        let databaseVersion;
        const hasVersionTable =
            typeof postgrator.commonClient?.hasVersionTable === "function"
                ? await postgrator.commonClient.hasVersionTable()
                : null;

        if (hasVersionTable === false) {
            logMessage(
                `table ${postgrator.commonClient.quotedSchemaTable()} does not exist - treating database version as 0 (dry run)`,
            );
            databaseVersion = 0;
        } else {
            try {
                databaseVersion = await postgrator.getDatabaseVersion();
            } catch (e) {
                if (!isMissingSchemaTableError(e)) {
                    throw e;
                }
                logMessage(
                    `table ${postgrator.commonClient.quotedSchemaTable()} does not exist - treating database version as 0 (dry run)`,
                );
                databaseVersion = 0;
            }
        }

        logMessage(`version of database is: ${databaseVersion}`);
        const pending = getPendingMigrations(
            migrations,
            databaseVersion,
            toVersion,
        );

        if (pending.length === 0) {
            logMessage("dry run: no migrations pending");
        } else {
            const directionLabel =
                Number(toVersion) >= Number(databaseVersion) ? "up" : "down";
            logMessage(
                `dry run: ${pending.length} pending migration(s) (migrating ${directionLabel} to ${toVersion}):`,
            );
            for (const migration of pending) {
                const actionLabel = migration.action === "do" ? "up" : "down";
                logMessage(`  [${actionLabel}] ${migration.filename}`);
            }
        }

        return pending;
    }

    const databaseVersion = await postgrator.getDatabaseVersion().catch(() => {
        logMessage(
            `table ${postgrator.commonClient.quotedSchemaTable()} does not exist - creating it.`,
        );
        return 0;
    });

    logMessage(`version of database is: ${databaseVersion}`);
    logMessage(
        `migrating ${toVersion >= databaseVersion ? "up" : "down"} to ${toVersion}`,
    );

    return postgrator.migrate(to);
};
