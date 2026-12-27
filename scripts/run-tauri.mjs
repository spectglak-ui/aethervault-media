#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

function cleanPathEntries(rawPath) {
  return rawPath
    .split(path.delimiter)
    .map((entry) => entry.replaceAll('"', "").trim())
    .filter(Boolean);
}

function findInPath(exeName, pathEntries) {
  for (const dir of pathEntries) {
    const candidate = path.join(dir, exeName);
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

function newestDir(parent, predicate = () => true) {
  if (!fs.existsSync(parent)) return null;
  const entries = fs
    .readdirSync(parent, { withFileTypes: true })
    .filter((d) => d.isDirectory() && predicate(path.join(parent, d.name)))
    .map((d) => d.name)
    .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
  return entries.length > 0 ? path.join(parent, entries[0]) : null;
}

function discoverWindowsMsvc() {
  const roots = [
    process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)",
    process.env.ProgramFiles || "C:\\Program Files",
  ];
  const editions = ["BuildTools", "Community", "Professional", "Enterprise", "Preview"];
  const msvcDirs = [];

  for (const root of roots) {
    const vsBase = path.join(root, "Microsoft Visual Studio");
    if (!fs.existsSync(vsBase)) continue;
    for (const yearOrVer of fs.readdirSync(vsBase, { withFileTypes: true })) {
      if (!yearOrVer.isDirectory()) continue;
      for (const edition of editions) {
        const msvcRoot = path.join(vsBase, yearOrVer.name, edition, "VC", "Tools", "MSVC");
        const chosen = newestDir(msvcRoot, (dir) =>
          fs.existsSync(path.join(dir, "bin", "HostX64", "x64", "link.exe"))
        );
        if (chosen) msvcDirs.push(chosen);
      }
    }
  }

  if (msvcDirs.length === 0) return null;
  msvcDirs.sort((a, b) => path.basename(b).localeCompare(path.basename(a), undefined, { numeric: true }));
  const msvc = msvcDirs[0];

  const kitsBase = path.join(
    process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)",
    "Windows Kits",
    "10"
  );
  const sdkLibDir = newestDir(path.join(kitsBase, "Lib"), (dir) =>
    fs.existsSync(path.join(dir, "ucrt", "x64", "libucrt.lib"))
  );
  const sdkVer = sdkLibDir ? path.basename(sdkLibDir) : null;

  const extraPath = [path.join(msvc, "bin", "HostX64", "x64")];
  const extraLib = [path.join(msvc, "lib", "x64")];
  const extraInclude = [path.join(msvc, "include")];

  if (sdkVer) {
    const sdkBin = path.join(kitsBase, "bin", sdkVer, "x64");
    if (fs.existsSync(sdkBin)) extraPath.push(sdkBin);
    extraLib.push(path.join(kitsBase, "Lib", sdkVer, "um", "x64"));
    extraLib.push(path.join(kitsBase, "Lib", sdkVer, "ucrt", "x64"));
    extraInclude.push(path.join(kitsBase, "Include", sdkVer, "ucrt"));
    extraInclude.push(path.join(kitsBase, "Include", sdkVer, "um"));
    extraInclude.push(path.join(kitsBase, "Include", sdkVer, "shared"));
  }

  return { extraPath, extraLib, extraInclude };
}

function buildEnv() {
  const env = { ...process.env };
  const pathKey = Object.keys(env).find((k) => k.toUpperCase() === "PATH") || "PATH";
  let entries = cleanPathEntries(env[pathKey] || "");

  const cargoBin = path.join(os.homedir(), ".cargo", "bin");
  if (fs.existsSync(cargoBin) && !entries.some((e) => e.toLowerCase() === cargoBin.toLowerCase())) {
    entries.unshift(cargoBin);
  } else if (fs.existsSync(cargoBin)) {
    entries = [cargoBin, ...entries.filter((e) => e.toLowerCase() !== cargoBin.toLowerCase())];
  }

  if (process.platform === "win32" && !findInPath("link.exe", entries)) {
    const msvc = discoverWindowsMsvc();
    if (msvc) {
      entries = [...msvc.extraPath, ...entries];
      const existingLib = (env.LIB || "").split(path.delimiter).filter(Boolean);
      const existingInc = (env.INCLUDE || "").split(path.delimiter).filter(Boolean);
      env.LIB = [...msvc.extraLib, ...existingLib].join(path.delimiter);
      env.INCLUDE = [...msvc.extraInclude, ...existingInc].join(path.delimiter);
    }
  }

  env[pathKey] = entries.join(path.delimiter);
  return env;
}

const args = process.argv.slice(2);
if (args.length === 0) {
  console.error("Usage: node scripts/run-tauri.mjs <dev|build|...>");
  process.exit(1);
}

const env = buildEnv();
const res = spawnSync("pnpm", ["--filter", "@aethervault/desktop", "tauri", ...args], {
  stdio: "inherit",
  shell: process.platform === "win32",
  env,
});

if (res.error) {
  console.error(res.error);
  process.exit(1);
}
process.exit(res.status ?? 0);
