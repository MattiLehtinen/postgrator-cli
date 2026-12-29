import getUsage from "command-line-usage";
import { lilconfig } from "lilconfig";
import { readFileSync } from "node:fs";
import path from "node:path";
import tap from "p-tap";
import Postgrator from "postgrator";
import yaml from "yaml";
import getClient from "./clients/index.js";
import parse, { sections } from "./command-line-options.js";

const pjson = JSON.parse(
    readFileSync(new URL("../package.json", import.meta.url)),
);

function printUsage() {
    const usage = getUsage(sections);
    console.log(usage);
}

function getMigrateToNumber(toArgument) {
    if ((!toArgument && toArgument !== 0) || toArgument === "max") {
        return "max";
    }
    return Number(toArgument).toString();
}

function getAbsolutePath(fileOrDirectory) {
    return (
        Array.isArray(fileOrDirectory) ? fileOrDirectory : [fileOrDirectory]
    ).map((targetPath) => {
        const absPath = path.isAbsolute(targetPath)
            ? targetPath
            : path.join(process.cwd(), targetPath);

        // Paths must use posix forward slashes to work properly ever since
        // postgrator updated to the newer version of glob
        //
        // https://github.com/rickbergfalk/postgrator/blob/master/CHANGELOG.md#800
        // https://github.com/isaacs/node-glob/blob/main/changelog.md#81
        return absPath.replaceAll(path.sep, path.posix.sep);
    });
}

const loadYaml = (_, content) => yaml.parse(content);

const getDefaults = async (loadPath) => {
    const explorer = lilconfig("postgrator", {
        loaders: {
            ".yaml": loadYaml,
            ".yml": loadYaml,
        },
    });

    return (
        loadPath
            ? explorer
                  .load(loadPath)
                  .catch(
                      tap.catch(
                          (e) =>
                              e.code === "ENOENT" &&
                              Promise.reject(
                                  new Error(
                                      `Config file not found: ${loadPath}`,
                                  ),
                              ),
                      ),
                  )
            : explorer.search()
    ).then((res) => res?.config ?? {});
};

const getPostgratorOptions = (options) => ({
    ...("to" in options ? { to: getMigrateToNumber(options.to) } : {}),
    ...("driver" in options ? { driver: options.driver } : {}),
    ...("database" in options ? { database: options.database } : {}),
    ...("migration-pattern" in options
        ? { migrationPattern: getAbsolutePath(options["migration-pattern"]) }
        : {}),
    ...("schema-table" in options
        ? { schemaTable: options["schema-table"] }
        : {}),
    ...("validate-checksum" in options
        ? { validateChecksum: options["validate-checksum"] }
        : {}),
    ...("dry-run" in options ? { dryRun: options["dry-run"] } : {}),
});

const getClientOptions = async (options) => ({
    ...("host" in options ? { host: options.host } : {}),
    ...("port" in options ? { port: options.port } : {}),
    ...("database" in options ? { database: options.database } : {}),
    ...("username" in options ? { username: options.username } : {}),
    ...("ssl" in options ? { ssl: options.ssl } : {}),
    ...(options.password
        ? { password: options.password }
        : options.password === null
          ? { password: await promptPassword() }
          : {}),
});

/**
 * Gets password from postgrator config or as user input
 * @returns {string} Promise<password>
 */
async function promptPassword() {
    // Ask password if it is not set
    const { default: readline } = await import("node:readline");

    const rl = readline.createInterface({
        input: process.stdin,
        output: process.stdout,
    });

    rl.stdoutMuted = true;

    rl._writeToOutput = function _writeToOutput(stringToWrite) {
        if (rl.stdoutMuted) {
            switch (stringToWrite) {
                case "\u0004":
                case "\n":
                case "\r":
                case "\r\n": {
                    break;
                }
                default: {
                    rl.output.write("*");
                }
            }
        } else {
            rl.output.write(stringToWrite);
        }
    };

    const password = await new Promise((res) => {
        rl.question("Password: ", res);
    });
    rl.history = rl.history.slice(1);
    rl.close();
    console.log("\n");
    return password;
}

/* -------------------------- Main ---------------------------------- */

export async function run(argv, { setExitCode = false } = {}) {
    const { help, version, config, "no-config": noConfig } = parse(argv); // first parse, without defaults

    // Print help if requested
    if (help) {
        printUsage();
        return Promise.resolve();
    }

    // Print version if requested
    if (version) {
        console.log(`Version: ${pjson.version}`);
        return Promise.resolve();
    }

    const defaults = noConfig ? {} : await getDefaults(config);
    const { command, ...options } = parse(argv, defaults);

    const postgratorOptions = getPostgratorOptions(options);

    const client = await getClient(
        postgratorOptions.driver,
        await getClientOptions(options),
    );
    await client.connect();

    let postgrator;
    try {
        postgrator = new Postgrator({
            ...postgratorOptions,
            execQuery: client.query,
            ...(client.execSqlScript
                ? { execSqlScript: client.execSqlScript }
                : {}),
        });
    } catch (e) {
        printUsage();
        return Promise.reject(e);
    }

    return command(postgrator, postgratorOptions)
        .then((result) => {
            if (setExitCode && postgratorOptions.dryRun) {
                process.exitCode =
                    Array.isArray(result) && result.length > 0 ? 1 : 0;
            }
            return result;
        })
        .finally(tap(() => client.end()))
        .catch((e) =>
            Promise.reject(e && typeof e === "string" ? new Error(e) : e),
        );
}
