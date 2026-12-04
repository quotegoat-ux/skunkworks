import { describeFlags, loadFlags } from "./flags.ts";

const flags = loadFlags();
console.log(`__NAME__ (flags: ${describeFlags(flags)})`);
