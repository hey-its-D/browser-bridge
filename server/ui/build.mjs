import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const templatePath = path.join(__dirname, "template.html");
const entryPath = path.join(__dirname, "app.js");
const outDir = path.join(__dirname, "dist");
const outPath = path.join(outDir, "browser-app.html");

const result = await esbuild.build({
  entryPoints: [entryPath],
  bundle: true,
  format: "iife",
  minify: true,
  write: false,
});

const bundledJs = result.outputFiles[0].text;
const safeJs = bundledJs.replace(/<\/script/gi, "<\\/script");
const template = fs.readFileSync(templatePath, "utf8");
const finalHtml = template.replace(
  "<!-- INJECT_SCRIPT -->",
  () => `<script>${safeJs}</script>`
);

fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(outPath, finalHtml, "utf8");
console.log(`Built ${outPath} (${Math.round(finalHtml.length / 1024)} KB)`);
