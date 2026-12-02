// Inlines results/ontology-study.json into the study page: node docs/build-study-page.mjs
import { readFileSync, writeFileSync } from "node:fs";
const dir = new URL(".", import.meta.url);
const data = readFileSync(new URL("../results/ontology-study.json", dir), "utf8");
const tpl = readFileSync(new URL("ontology-study.template.html", dir), "utf8");
writeFileSync(new URL("ontology-study.html", dir), tpl.replace("__DATA__", data.replace(/</g, "\\u003c")));
