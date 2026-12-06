import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { runTests } from "../src/runner.ts";
import { testEnvironment, windowsSystemProgram } from "../src/test-environment.ts";

// The side-tutor fork's emptied environment for test programs (decision 11 of
// the upstream 0.8.0 merge): an allow-list; on POSIX HOME is the run's
// workspace, on Windows the user's real profile folders are passed. The
// real-spawn cases run on Linux (server-image.yml) and on Windows
// (side-tutor-windows.yml); a failure prints the child's variable names.

const SECRETS = {
  OPENAI_API_KEY: "sk-openai-canary",
  ANTHROPIC_API_KEY: "sk-ant-canary",
  DEEPGRAM_API_KEY: "deepgram-canary",
  LH_GATE_SECRET: "gate-canary",
  LH_ACCOUNT_TAG: "ABC",
  LH_AUTH_FILE: "/data/secrets/auth.json",
  LH_DATA_DIR: "/data/data",
  NODE_OPTIONS: "--require /tmp/evil.js",
  GITHUB_TOKEN: "ghp-canary",
  AWS_SECRET_ACCESS_KEY: "aws-canary",
  SOME_PASSWORD: "password-canary",
};

test("POSIX: only PATH, TZ, LANG, LC_ALL, LC_CTYPE and TMPDIR are kept; HOME is the workspace", () => {
  const parent = {
    ...SECRETS,
    PATH: "/data/home/.local/bin:/usr/local/bin:/usr/bin:/bin",
    TZ: "Europe/Stockholm",
    LANG: "C.UTF-8",
    LC_ALL: "C.UTF-8",
    LC_CTYPE: "C.UTF-8",
    TMPDIR: "/var/tmp",
    HOME: "/data/home",
    USER: "node",
    Path: "C:\\not-on-posix",
    SystemRoot: "C:\\Windows",
    UNSET: undefined,
  };
  assert.deepEqual(testEnvironment(parent, "linux", "/runs/q/attempt-1"), {
    PATH: "/data/home/.local/bin:/usr/local/bin:/usr/bin:/bin",
    TZ: "Europe/Stockholm",
    LANG: "C.UTF-8",
    LC_ALL: "C.UTF-8",
    LC_CTYPE: "C.UTF-8",
    TMPDIR: "/var/tmp",
    HOME: "/runs/q/attempt-1",
  });
  assert.deepEqual(testEnvironment(parent, "darwin", "/w"), testEnvironment(parent, "linux", "/w"));
});

test("POSIX: nothing is invented for a value the parent doesn't have", () => {
  assert.deepEqual(testEnvironment({ ...SECRETS, PATH: "/usr/bin" }, "linux", "/w"), { PATH: "/usr/bin", HOME: "/w" });
  assert.deepEqual(testEnvironment({}, "linux", "/w"), { HOME: "/w" });
});

test("Windows: the system values and the user's real profile folders, matched in any casing and kept under the parent's name", () => {
  const parent = {
    ...SECRETS,
    Path: "C:\\Windows\\system32;C:\\Program Files\\nodejs\\",
    PATHEXT: ".COM;.EXE;.BAT;.CMD;.PY",
    SystemRoot: "C:\\WINDOWS",
    SYSTEMDRIVE: "C:",
    windir: "C:\\WINDOWS",
    ComSpec: "C:\\WINDOWS\\system32\\cmd.exe",
    TEMP: "C:\\Users\\learner\\AppData\\Local\\Temp",
    tmp: "C:\\Users\\learner\\AppData\\Local\\Temp",
    NUMBER_OF_PROCESSORS: "8",
    PROCESSOR_ARCHITECTURE: "AMD64",
    LOCALAPPDATA: "C:\\Users\\learner\\AppData\\Local",
    APPDATA: "C:\\Users\\learner\\AppData\\Roaming",
    UserProfile: "C:\\Users\\learner",
    HOMEDRIVE: "C:",
    HOMEPATH: "\\Users\\learner",
    HOME: "C:\\Users\\learner\\git-bash-home",
    USERNAME: "learner",
    USERDOMAIN: "PC",
    LOGONSERVER: "\\\\PC",
    TZ: "Europe/Stockholm",
    TMPDIR: "C:\\not-on-windows",
  };
  const workspace = "C:\\data\\core-plugin-data\\coding-questions\\test-runs\\q\\attempt-1";
  assert.deepEqual(testEnvironment(parent, "win32", workspace), {
    Path: "C:\\Windows\\system32;C:\\Program Files\\nodejs\\",
    TZ: "Europe/Stockholm",
    PATHEXT: ".COM;.EXE;.BAT;.CMD;.PY",
    SystemRoot: "C:\\WINDOWS",
    SYSTEMDRIVE: "C:",
    windir: "C:\\WINDOWS",
    ComSpec: "C:\\WINDOWS\\system32\\cmd.exe",
    TEMP: "C:\\Users\\learner\\AppData\\Local\\Temp",
    tmp: "C:\\Users\\learner\\AppData\\Local\\Temp",
    NUMBER_OF_PROCESSORS: "8",
    PROCESSOR_ARCHITECTURE: "AMD64",
    UserProfile: "C:\\Users\\learner",
    APPDATA: "C:\\Users\\learner\\AppData\\Roaming",
    LOCALAPPDATA: "C:\\Users\\learner\\AppData\\Local",
    HOMEDRIVE: "C:",
    HOMEPATH: "\\Users\\learner",
  });
  // Nothing points at the workspace on Windows, and HOME isn't passed (Git Bash sets one).
  assert.equal(Object.values(testEnvironment(parent, "win32", workspace)).includes(workspace), false);
});

test("Windows: taskkill is started by its absolute path in System32", () => {
  assert.equal(windowsSystemProgram({ SystemRoot: "C:\\WINDOWS" }, "taskkill.exe"), "C:\\WINDOWS\\System32\\taskkill.exe");
  assert.equal(windowsSystemProgram({ SYSTEMROOT: "D:\\Win\\" }, "taskkill.exe"), "D:\\Win\\System32\\taskkill.exe");
  assert.equal(windowsSystemProgram({ windir: "E:\\Windows" }, "taskkill.exe"), "E:\\Windows\\System32\\taskkill.exe");
  assert.equal(windowsSystemProgram({ SystemRoot: "", WINDIR: "E:\\Windows" }, "taskkill.exe"), "E:\\Windows\\System32\\taskkill.exe");
  assert.equal(windowsSystemProgram({ PATH: ".;C:\\evil" }, "taskkill.exe"), "C:\\Windows\\System32\\taskkill.exe");
});

test("every kept name is one of the listed ones, on both platforms", () => {
  const allowed = new Set(["PATH", "TZ", "LANG", "LC_ALL", "LC_CTYPE", "TMPDIR", "HOME", "PATHEXT", "SYSTEMROOT", "SYSTEMDRIVE", "WINDIR", "COMSPEC", "TEMP", "TMP", "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "HOMEDRIVE", "HOMEPATH"]);
  for (const platform of ["linux", "win32"] as const) {
    const names = Object.keys(testEnvironment({ ...process.env, ...SECRETS }, platform, "/w"));
    for (const name of names) assert.ok(allowed.has(name.toUpperCase()), `${platform}: ${name}`);
    for (const name of Object.keys(SECRETS)) assert.equal(names.includes(name), false, `${platform}: ${name}`);
  }
});

async function fixture(t: TestContext) {
  const root = await mkdtemp(path.join(os.tmpdir(), "coding-env-test-"));
  const saved = new Map(Object.keys(SECRETS).map((name) => [name, process.env[name]]));
  // Canaries in the parent: a test program must see none of them. NODE_OPTIONS
  // is set to something harmless here; inherited, it would still show.
  Object.assign(process.env, SECRETS, { NODE_OPTIONS: "--no-warnings" });
  t.after(async () => {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await rm(root, { recursive: true, force: true });
  });
  return { dataDirectory: path.join(root, "plugin-data"), questionId: "env", answer: "answer" };
}

// What a real child receives, by NAME. Names are compared without regard to
// case (Windows' are case-insensitive; Python upper-cases them there).
const KEPT_POSIX = ["PATH", "TZ", "LANG", "LC_ALL", "LC_CTYPE", "TMPDIR", "HOME"];
const KEPT_WINDOWS = ["PATH", "TZ", "LANG", "LC_ALL", "LC_CTYPE", "PATHEXT", "SYSTEMROOT", "SYSTEMDRIVE", "WINDIR", "COMSPEC", "TEMP", "TMP", "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "HOMEDRIVE", "HOMEPATH"];
// Added by Node's process layer itself on Windows when missing (libuv's
// required variables): account names, not values from the app's environment.
const ADDED_BY_NODE_ON_WINDOWS = ["LOGONSERVER", "USERDOMAIN", "USERNAME"];

function expectedNames(): Set<string> {
  const names = process.platform === "win32" ? [...KEPT_WINDOWS, ...ADDED_BY_NODE_ON_WINDOWS] : [...KEPT_POSIX];
  // Node copies NODE_V8_COVERAGE into every child when the parent collects coverage.
  if (process.env.NODE_V8_COVERAGE !== undefined) names.push("NODE_V8_COVERAGE");
  return new Set(names);
}

function lookup(env: Record<string, string>, name: string): string | undefined {
  const wanted = name.toUpperCase();
  return Object.entries(env).find(([key]) => key.toUpperCase() === wanted)?.[1];
}

/** The child's variable NAMES (never values), for failure messages. */
const namesOf = (env: Record<string, string>) => `the child's variables: ${Object.keys(env).sort().join(", ")}`;

function assertClean(env: Record<string, string>) {
  const names = new Set(Object.keys(env).map((name) => name.toUpperCase()));
  for (const name of Object.keys(SECRETS)) assert.equal(names.has(name.toUpperCase()), false, `${name} reached the test program; ${namesOf(env)}`);
  // Values long enough not to occur by chance in a real path (the 3-letter tag is checked by name).
  for (const value of Object.values(SECRETS).filter((v) => v.length >= 8)) {
    assert.equal(Object.values(env).some((v) => v.includes(value)), false, `a secret's value reached the test program; ${namesOf(env)}`);
  }
  assert.equal(lookup(env, "PATH"), process.env.PATH, namesOf(env));
}

/** Only listed names (and, on Windows, the ones Node adds itself); "=C:"-style per-drive entries aside. */
function assertOnlyListed(env: Record<string, string>) {
  const expected = expectedNames();
  const extra = Object.keys(env).filter((name) => !expected.has(name.toUpperCase()) && !(process.platform === "win32" && name.startsWith("=")));
  assert.deepEqual(extra, [], namesOf(env));
}

/** POSIX: HOME is the run's workspace. Windows: no HOME, and the real profile folder. */
function assertHome(env: Record<string, string>, realHome: string | null, cwd: string) {
  if (process.platform === "win32") {
    assert.equal(lookup(env, "HOME"), undefined, namesOf(env));
    assert.equal(lookup(env, "USERPROFILE"), process.env.USERPROFILE, namesOf(env));
  } else {
    assert.equal(realHome, cwd, namesOf(env));
  }
}

const printEnvNode = "const h = process.env.HOME; process.stdout.write(JSON.stringify({env: process.env, realHome: h ? require('node:fs').realpathSync(h) : null, cwd: process.cwd()}))";

test("a real node program reads its code from stdin, finds node through PATH and sees no secret", async (t) => {
  const f = await fixture(t);
  const result = await runTests({ ...f, tests: { program: path.basename(process.execPath), args: ["-"], code: printEnvNode } });
  assert.equal(result.status, "passed", result.stderr);
  const { env, realHome, cwd } = JSON.parse(result.stdout);
  assertClean(env);
  assertOnlyListed(env);
  assertHome(env, realHome, cwd);
});

// python3 where it answers (Linux, macOS); python otherwise (Windows, where
// python3 may be only the Store's alias, which exits non-zero).
const python = ["python3", "python"].find((program) => spawnSync(program, ["--version"]).status === 0);

test("a real Python program reads its code from stdin and sees no secret", { skip: !python && "neither python3 nor python is installed" }, async (t) => {
  const f = await fixture(t);
  const code = "import json, os\nh = os.environ.get('HOME')\nprint(json.dumps({'env': dict(os.environ), 'realHome': os.path.realpath(h) if h else None, 'cwd': os.getcwd()}))\n";
  const result = await runTests({ ...f, tests: { program: python!, args: ["-"], code } });
  assert.equal(result.status, "passed", result.stderr);
  const { env, realHome, cwd } = JSON.parse(result.stdout);
  assertClean(env);
  assertOnlyListed(env);
  assertHome(env, realHome, cwd);
});

test("a shell script on stdin can start another program through PATH, which sees no secret either", { skip: process.platform === "win32" && "POSIX sh only: Windows has no sh to read a script from stdin" }, async (t) => {
  const f = await fixture(t);
  const code = `${path.basename(process.execPath)} -e 'process.stdout.write(JSON.stringify({env: process.env, realHome: require("node:fs").realpathSync(process.env.HOME), cwd: process.cwd()}))'\n`;
  const result = await runTests({ ...f, tests: { program: "sh", args: ["-s"], code } });
  assert.equal(result.status, "passed", result.stderr);
  const { env, realHome, cwd } = JSON.parse(result.stdout);
  // The shell adds its own (PWD, SHLVL, _), so only the secrets are checked here.
  assertClean(env);
  assertHome(env, realHome, cwd);
});
