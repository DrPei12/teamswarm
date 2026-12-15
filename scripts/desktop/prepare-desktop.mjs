import { lstatSync, realpathSync, rmSync, mkdirSync, readFileSync, writeFileSync, existsSync, chmodSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { verifyBuild, digest } from "../release/release-identity.mjs";
import { packageInventory, copyPackageInput as copy } from "./package-inventory.mjs";
import { desktopNode } from "./desktop-runtime.mjs";
import { desktopTarget } from "./desktop-platform.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
if (!process.version.startsWith("v24.")) throw new Error("Build TeamSwarm with Node.js 24.");
const platform = desktopTarget();
if (platform.platform !== process.platform || platform.arch !== process.arch)
  throw new Error("Build desktop packages on the matching operating system and architecture.");
const identity = verifyBuild(root);
const runtime = await desktopNode(root, platform);
const target = path.join(root, ".codex-local/desktop-stage", platform.key, "product");
if (existsSync(target)) {
  if (lstatSync(target).isSymbolicLink() || realpathSync(target) !== realpathSync(path.dirname(target)) + path.sep + "product")
    throw new Error("Refusing to clean an unexpected staging directory.");
  rmSync(target, { recursive: true });
}
mkdirSync(target, { recursive: true });
for (const item of ["apps/server/dist", "apps/renderer/dist", "README.md", "README.zh-CN.md", "LICENSE", "NOTICE", "THIRD_PARTY_NOTICES.md"])
  copy(path.join(root, item), path.join(target, item));
for (const item of ["scripts/dev/start-product.mjs", "scripts/dev/runtime-temp.mjs", "scripts/dev/platform.cjs", "scripts/dev/data-tools.mjs", "scripts/release/release-identity.mjs", "scripts/harness/install-harnesses.mjs", "scripts/harness/opencode-probe-sdk-install.mjs"])
  copy(path.join(root, item), path.join(target, item));
copy(runtime.file, path.join(target, "runtime", platform.node));
let supervisor;
if (platform.platform === "darwin") {
  const file = "runtime/owned-process-darwin";
  const output = path.join(target, file);
  const source = path.join(root, "apps/server/src/runtime/harness/owned-process-darwin.c");
  const compile = spawnSync("/usr/bin/xcrun", ["--sdk", "macosx", "clang", "-std=c11", "-O2", "-Wall", "-Wextra", "-Werror",
    "-mmacosx-version-min=11.0", "-arch", platform.arch === "x64" ? "x86_64" : "arm64", source, "-o", output],
    { cwd: root, encoding: "utf8", timeout: 60000 });
  if (compile.error || compile.status !== 0) throw new Error("macOS process supervisor compilation failed: " + (compile.stderr || compile.error?.message));
  chmodSync(output, 0o755);
  supervisor = { file, sha256: digest(readFileSync(output)) };
}
const codexRoot = path.join(root, "node_modules/@openai", platform.codexPackage, "vendor", platform.triple);
if (!existsSync(codexRoot)) throw new Error("The target Codex runtime is missing. Install dependencies on the target platform with optional dependencies enabled.");
copy(codexRoot, path.join(target, "runtime/codex"));
copy(path.join(root, "apps/desktop/licenses"), path.join(target, "licenses"));
copy(path.join(root, "apps/renderer/licenses"), path.join(target, "licenses/frontend"));
copy(path.join(root, "THIRD_PARTY_NOTICES.md"), path.join(target, "licenses/frontend.md"));
copy(path.join(root, "apps/renderer/public/fonts/LICENSE.txt"), path.join(target, "licenses/Inter-LICENSE.txt"));
const lock = JSON.parse(readFileSync(path.join(root, "package-lock.json"), "utf8"));
const dependencies = Object.fromEntries(["express", "jsonc-parser", "smol-toml", "yaml", "zod", "@earendil-works/pi-ai", "jose", "ajv", "chokidar", "http-proxy-3", "ignore", "@modelcontextprotocol/sdk"].map(name => [name,
  lock.packages["node_modules/" + name]?.version || lock.packages["apps/server/node_modules/" + name]?.version]));
if (Object.values(dependencies).some(value => !value)) throw new Error("A service dependency is missing from the lockfile.");
writeFileSync(path.join(target, "package.json"), JSON.stringify({ name: "teamswarm-service", version: identity.version,
  private: true, type: "module", license: lock.packages[""].license, dependencies }, null, 2));
copy(path.join(root, "apps/desktop/service-package-lock.json"), path.join(target, "package-lock.json"));
const npm = process.env.npm_execpath;
if (!npm) throw new Error("Use npm run desktop:prepare.");
const result = spawnSync(process.execPath, [npm, "ci", "--omit=dev", "--ignore-scripts", "--no-bin-links", "--no-audit", "--no-fund"],
  { cwd: target, windowsHide: true, stdio: "inherit" });
if (result.error || result.status !== 0) throw new Error("Service dependency installation failed.");
copy(path.join(root, "packages/contracts"), path.join(target, "node_modules/@team/contracts"));
copy(path.join(root, "packages/harnesses"), path.join(target, "packages/harnesses"));
const npmRoot = path.join(root, "node_modules/npm");
if (JSON.parse(readFileSync(path.join(npmRoot, "package.json"), "utf8")).version !== runtime.npmVersion)
  throw new Error("Packaged npm differs from the pinned runtime.");
copy(npmRoot, path.join(target, "runtime/node_modules/npm"));
copy(path.join(root, "config/harnesses.json"), path.join(target, "config/harnesses.json"));
for (const item of ["config/opencode-probe-sdk/package.json", "config/opencode-probe-sdk/package-lock.json"])
  copy(path.join(root, item), path.join(target, item));
if (platform.platform === "win32") {
  for (const command of ["npm", "npx"])
    writeFileSync(path.join(target, `runtime/${command}.cmd`), `@ECHO OFF\r\n"%~dp0node.exe" "%~dp0node_modules\\npm\\bin\\${command}-cli.js" %*\r\n`);
  writeFileSync(path.join(target, "TeamSwarm-Tools.cmd"), '@ECHO OFF\r\n"%~dp0runtime\\node.exe" "%~dp0scripts\\dev\\data-tools.mjs" %*\r\n');
  writeFileSync(path.join(target, "Install-Harnesses.cmd"), '@ECHO OFF\r\n"%~dp0runtime\\node.exe" "%~dp0scripts\\harness\\install-harnesses.mjs" %*\r\n');
} else {
  const shell = (file, body) => { writeFileSync(path.join(target, file), '#!/bin/sh\nset -eu\nbasedir=$(CDPATH= cd -P "$(dirname "$0")" && pwd)\n' + body + '\n', { mode: 0o755 }); chmodSync(path.join(target, file), 0o755); };
  for (const command of ["npm", "npx"])
    shell(`runtime/${command}`, `exec "$basedir/node" "$basedir/node_modules/npm/bin/${command}-cli.js" "$@"`);
  shell("TeamSwarm-Tools.sh", 'exec "$basedir/runtime/node" "$basedir/scripts/dev/data-tools.mjs" "$@"');
  shell("Install-Harnesses.sh", 'exec "$basedir/runtime/node" "$basedir/scripts/harness/install-harnesses.mjs" "$@"');
}
// Preserve the approved icon and its hand-tuned small sizes.
copy(path.join(root, "apps/renderer/branding/logo.ico"), path.join(root, "apps/desktop/icon.ico"));
copy(path.join(root, "apps/renderer/branding/logo.png"), path.join(root, "apps/desktop/icon.png"));
const codexVersion = JSON.parse(readFileSync(path.join(root, "node_modules/@openai/codex/package.json"), "utf8")).version;
writeFileSync(path.join(target, "runtime-manifest.json"), JSON.stringify({ platform: platform.platform, arch: platform.arch,
  node: runtime.nodeVersion, nodeFile: `runtime/${platform.node}`, nodeSha256: digest(readFileSync(path.join(target, "runtime", platform.node))),
  codex: codexVersion, codexFile: `runtime/codex/bin/${platform.codex}`, codexSha256: digest(readFileSync(path.join(target, "runtime/codex/bin", platform.codex))),
  npm: runtime.npmVersion, service: dependencies, ...(supervisor ? { supervisor } : {}) }, null, 2));
verifyBuild(root);
writeFileSync(path.join(target, "build-identity.json"), JSON.stringify(identity, null, 2));
writeFileSync(path.join(target, "package-inventory.json"), JSON.stringify(packageInventory(target, root), null, 2));
console.log(`Prepared ${platform.label} ${platform.arch} runtime and package inventory.`);
