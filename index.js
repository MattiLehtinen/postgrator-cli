#!/usr/bin/env node

import { argv } from "node:process";
import { run } from "./lib/postgrator-cli.js";

await run(argv, { setExitCode: true }).catch((e) => {
    console.log(`Error: ${e.message}`);
    process.exitCode = 1;
});
