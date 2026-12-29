// 前端构建：T0 阶段前端是原生 JS（index.html / theme-boot.js / app.js / styles.css），
// 无需打包。此脚本保留为占位，与简记 build.mjs 接口对齐，
// 后续引入 CodeMirror 等依赖时在此用 esbuild 打包产出 src/bundle.js。
import { copyFileSync, mkdirSync, existsSync } from "node:fs";

const src = new URL("../src", import.meta.url).pathname;
if (!existsSync(src)) throw new Error("src/ 不存在");
// T0：无 bundle 需求，直接通过。
console.log("[build] T0 frontend: no bundle needed (vanilla JS)");
