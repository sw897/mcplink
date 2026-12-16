import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";

const signed = process.argv.includes("--signed");
const withUpdates = process.argv.includes("--with-updates");
const ciPrebuilt = process.argv.includes("--ci-prebuilt");
if (process.argv.slice(2).some((arg) => !["--signed", "--with-updates", "--ci-prebuilt"].includes(arg)))
  throw new Error("Usage: npm run release:windows -- [--signed] [--with-updates] [--ci-prebuilt]");
if (ciPrebuilt && (signed || withUpdates || process.env.GITHUB_ACTIONS !== "true" || !process.env.WINDOWS_NATIVE_RECORD))
  throw new Error("--ci-prebuilt requires an unsigned preview build from this CI run");
if (withUpdates && !process.env.TAURI_SIGNING_PRIVATE_KEY && !process.env.TAURI_SIGNING_PRIVATE_KEY_PATH)
  throw new Error("--with-updates requires an updater signing key in the environment");
// Keep the updater identity out of build tools, package hooks and acceptance runs.
const updaterEnv = {};
for (const name of ["TAURI_SIGNING_PRIVATE_KEY", "TAURI_SIGNING_PRIVATE_KEY_PATH", "TAURI_SIGNING_PRIVATE_KEY_PASSWORD"]) {
  if (process.env[name] !== undefined) updaterEnv[name] = process.env[name];
  delete process.env[name];
}
if (process.platform !== "win32" || process.arch !== "x64")
  throw new Error("Windows x64 is required");
const env = { ...process.env };
const signScript = resolve("scripts/sign-windows.ps1");
const sign = (args) =>
  execFileSync(
    "powershell.exe",
    ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", signScript, ...args],
    { stdio: "inherit", env },
  );
if (signed) sign(["-PreflightOnly"]);
delete env.MCPLINK_WINDOWS_SIGNING;
if (signed) env.MCPLINK_WINDOWS_SIGNING = "1";
const version = JSON.parse(readFileSync("package.json", "utf8")).version;
const stamp = new Date().toISOString().replaceAll(/[:.]/g, "-");
const record = resolve(`artifacts/e2e/release-windows/${stamp}`);
mkdirSync(record, { recursive: true });
const run = (command, args, environment = env) =>
  execFileSync(command, args, { stdio: "inherit", env: environment });
if (!env.npm_execpath)
  throw new Error("Start this script through npm run release:windows");
const npm = (args) => run(process.execPath, [env.npm_execpath, ...args]);
run("python", [
  "scripts/release_manifest.py",
  "--require-clean",
  "--record",
  join(record, "source"),
]);
if (!ciPrebuilt) {
  npm(["run", "check"]);
  execFileSync(process.execPath, [env.npm_execpath, "run", "bundle", "--", "--test-fixtures"], {
    stdio: "inherit",
    env: { ...env, MCPLINK_WINDOWS_SIGNING: "0" },
  });
}
const fixtureRoot = resolve("target/fixture-bundle/release");
const fixtureInstaller = readdirSync(join(fixtureRoot, "bundle/nsis")).find(
  (name) => name.endsWith("-setup.exe") && name.includes(`_${version}_`),
);
if (!fixtureInstaller) throw new Error("Missing fixture NSIS installer");
if (!ciPrebuilt) {
  const config = join(record, "signing-config.json");
  writeFileSync(
    config,
    JSON.stringify({
      bundle: {
        windows: signed
          ? {
              signCommand: {
                cmd: "powershell.exe",
                args: [
                  "-NoProfile",
                  "-ExecutionPolicy",
                  "Bypass",
                  "-File",
                  signScript,
                  "-FilePath",
                  "%1",
                ],
              },
            }
          : { signCommand: null, certificateThumbprint: null },
      },
    }),
  );
  npm(["run", "bundle", "--", "--config", config]);
}
const installers = readdirSync("target/release/bundle/nsis").filter(
  (n) => n.endsWith("-setup.exe") && n.includes(`_${version}_`),
);
if (installers.length !== 1)
  throw new Error("Expected exactly one version-matching NSIS installer");
const installer = resolve("target/release/bundle/nsis", installers[0]);
const before = JSON.parse(
  readFileSync(join(record, "source/release-manifest.json"), "utf8"),
);
if (ciPrebuilt) {
  const candidate = JSON.parse(
    readFileSync(resolve(env.WINDOWS_NATIVE_RECORD, "candidate/release-manifest.json"), "utf8"),
  );
  const sha256 = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");
  if (candidate.conclusion !== "PASS"
      || candidate.revision !== env.GITHUB_SHA || candidate.revision !== before.revision
      || candidate.fixture_vault_supported !== false
      || JSON.stringify(candidate.source_files) !== JSON.stringify(before.source_files)
      || sha256(installer) !== candidate.artifacts[installers[0]]?.sha256
      || ["mcplink.exe", "mcplink-desktop.exe"].some((name) =>
        sha256(join("target/release", name)) !== candidate.binaries[name]?.sha256)) {
    throw new Error("The native Windows installer and binaries must match this CI build");
  }
  console.log(`Reusing the verified Windows CI bundle from ${candidate.revision}`);
}
if (signed)
  for (const file of [
    installer,
    "target/release/mcplink.exe",
    "target/release/mcplink-desktop.exe",
  ])
    sign(["-VerifyOnly", "-FilePath", resolve(file)]);
env.MCPLINK_E2E_BINARY = resolve("target/release/mcplink.exe");
run("python", [
  "tests/e2e/release_vault.py",
  "--binary", env.MCPLINK_E2E_BINARY,
  "--record", join(record, "release-vault"),
]);
run("python", [
  "tests/e2e/windows_installer.py",
  "--installer", installer, "--production",
  "--record", join(record, "distributable-installed"),
  ...(signed ? ["--require-signature"] : []),
]);
env.MCPLINK_E2E_BINARY = join(fixtureRoot, "mcplink.exe");
run("python", [
  "tests/e2e/windows_installer.py",
  "--installer",
  join(fixtureRoot, "bundle/nsis", fixtureInstaller),
  "--record",
  join(record, "installed"),
  ...(env.MCPLINK_PREVIOUS_INSTALLER
    ? ["--previous-installer", env.MCPLINK_PREVIOUS_INSTALLER]
    : []),
]);
for (const test of [
  "agent_cli",
  "aggregate_gateway",
  "entry_policy",
  "catalog_refresh",
  "cli_workflow",
  "daemon_lifecycle",
])
  run("python", [`tests/e2e/${test}.py`, "--record", join(record, test)]);
run("python", [
  "scripts/release_manifest.py",
  "--require-clean",
  "--record",
  join(record, "source-after"),
  "--binary",
  "target/release/mcplink.exe",
  "--binary",
  "target/release/mcplink-desktop.exe",
]);
const after = JSON.parse(
  readFileSync(join(record, "source-after/release-manifest.json"), "utf8"),
);
if (JSON.stringify(before.source_files) !== JSON.stringify(after.source_files))
  throw new Error("Source changed during release validation");
const output = resolve(`artifacts/releases/${version}/${stamp}`);
mkdirSync(output, { recursive: true });
const setup = join(output, installers[0]);
copyFileSync(installer, setup);
const cli = join(output, `mcplink_cli_${version}_x86_64-pc-windows-msvc.zip`);
run("python", [
  "scripts/package_windows.py",
  "--binary",
  "target/release/mcplink.exe",
  "--output",
  cli,
]);
copyFileSync("docs/release-notes.md", join(output, "RELEASE_NOTES.md"));
run("python", [
  "scripts/release_manifest.py",
  "--require-clean",
  "--without-fixture-vault",
  "--record",
  output,
  "--artifact",
  setup,
  "--artifact",
  cli,
]);
writeFileSync(
  join(output, "verification.json"),
  JSON.stringify(
    {
      version,
      signed,
      publisherSignatureVerified: signed,
      installedDistributable: JSON.parse(readFileSync(join(record, "distributable-installed/report.json"), "utf8")),
      installed: JSON.parse(
        readFileSync(join(record, "installed/report.json"), "utf8"),
      ),
      suites: Object.fromEntries(
        [
          "agent_cli",
          "aggregate_gateway",
          "entry_policy",
          "catalog_refresh",
          "cli_workflow",
          "daemon_lifecycle",
        ].map((test) => [
          test,
          JSON.parse(readFileSync(join(record, test, "report.json"), "utf8"))
            .conclusion,
        ]),
      ),
    },
    null,
    2,
  ) + "\n",
);
if (withUpdates) run("python", ["scripts/prepare_updater.py", "--directory", output, "--platform", "windows"], { ...process.env, ...updaterEnv });
console.log(`Release candidate: ${output}`);
