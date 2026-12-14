// Wrangler emits trailing spaces before some multiline unions.
import {readFileSync,writeFileSync} from "node:fs";
const path = new URL("../src/worker/env.d.ts",import.meta.url);
const source = readFileSync(path,"utf8");
const clean = source.replace(/[ \t]+$/gm,"");
if (source !== clean) writeFileSync(path,clean);
