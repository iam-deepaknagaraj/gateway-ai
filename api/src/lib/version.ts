import pkg from "../../package.json" with { type: "json" };

/** Gateway's version number. Change it with `node scripts/version.mjs <number>` in the project folder. */
export const VERSION: string = pkg.version;
