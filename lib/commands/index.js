import migrate, {
    COMMAND_MIGRATE,
    dryRunOptionDefinition,
    optionDefinitions as migrateDefinitions,
} from "./migrate.js";
import dropSchema, { COMMAND_DROP_SCHEMA } from "./drop-schema.js";

export default (command, defaults = {}) => {
    if (command === "max") {
        return {
            command: migrate,
            constants: { to: "max" },
            definitions: [dryRunOptionDefinition],
        };
    }

    if (isPositiveInteger(command)) {
        return {
            command: migrate,
            constants: { to: Number.parseInt(command, 10) },
            definitions: [dryRunOptionDefinition],
        };
    }

    if (command === COMMAND_MIGRATE || command === null) {
        return {
            command: migrate,
            definitions: migrateDefinitions(defaults, command === null),
        };
    }

    if (command === COMMAND_DROP_SCHEMA) {
        return {
            command: dropSchema,
        };
    }

    return {
        command: () => Promise.reject(new Error("Invalid command.")),
    };
};

function isPositiveInteger(val) {
    const parsed = Number.parseFloat(val);
    return Number.isInteger(parsed) && parsed >= 0;
}
export { optionDefinitions } from "./migrate.js";
