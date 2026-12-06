import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { runTests } from "../src/runner.ts";
import { testEnvironment } from "../src/test-environment.ts";

// The side-tutor fork's emptied environment for test programs (decision 11 of
// the upstream 0.8.0 merge): an allow-list, HOME at the run's workspace.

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

test("Windows: the system values a program needs, matched in any casing and kept under the parent's name", () => {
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
    USERPROFILE: "C:\\Users\\learner",
    HOMEDRIVE: "C:",
    HOMEPATH: "\\Users\\learner",
    USERNAME: "learner",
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
    LOCALAPPDATA: "C:\\Users\\learner\\AppData\\Local",
    HOME: workspace,
    USERPROFILE: workspace,
    APPDATA: workspace,
  });
});

test("every kept name is one of the listed ones, on both platforms", () => {
  const allowed = new Set(["PATH", "TZ", "LANG", "LC_ALL", "LC_CTYPE", "TMPDIR", "HOME", "PATHEXT", "SYSTEMROOT", "SYSTEMDRIVE", "WINDIR", "COMSPEC", "TEMP", "TMP", "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE", "LOCALAPPDATA", "USERPROFILE", "APPDATA"]);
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

const printEnvNode = "process.stdout.write(JSON.stringify({env: process.env, realHome: require('node:fs').realpathSync(process.env.HOME), cwd: process.cwd()}))";

function assertClean(env: Record<string, string>) {
  for (const name of Object.keys(SECRETS)) assert.equal(name in env, false, `${name} reached the test program`);
  for (const value of Object.values(SECRETS)) {
    assert.equal(Object.values(env).some((v) => v.includes(value)), false, `a secret's value reached the test program`);
  }
  assert.equal(env.PATH, process.env.PATH);
}

test("a real node program reads its code from stdin, finds node through PATH and sees no secret", async (t) => {
  const f = await fixture(t);
  const result = await runTests({ ...f, tests: { program: path.basename(process.execPath), args: ["-"], code: printEnvNode } });
  assert.equal(result.status, "passed", result.stderr);
  const { env, realHome, cwd } = JSON.parse(result.stdout);
  assertClean(env);
  assert.equal(realHome, cwd);
  assert.deepEqual(Object.keys(env).filter((name) => !["PATH", "TZ", "LANG", "LC_ALL", "LC_CTYPE", "TMPDIR", "HOME"].includes(name)), []);
});

const python = spawnSync("python3", ["--version"]).status === 0;

test("a real python3 program reads its code from stdin and sees no secret", { skip: !python && "python3 is not installed" }, async (t) => {
  const f = await fixture(t);
  const code = "import json, os\nprint(json.dumps({'env': dict(os.environ), 'realHome': os.path.realpath(os.environ['HOME']), 'cwd': os.getcwd()}))\n";
  const result = await runTests({ ...f, tests: { program: "python3", args: ["-"], code } });
  assert.equal(result.status, "passed", result.stderr);
  const { env, realHome, cwd } = JSON.parse(result.stdout);
  assertClean(env);
  assert.equal(realHome, cwd);
});

test("a shell script on stdin can start another program through PATH, which sees no secret either", { skip: process.platform === "win32" }, async (t) => {
  const f = await fixture(t);
  const code = `${path.basename(process.execPath)} -e 'process.stdout.write(JSON.stringify({env: process.env, realHome: require("node:fs").realpathSync(process.env.HOME), cwd: process.cwd()}))'\n`;
  const result = await runTests({ ...f, tests: { program: "sh", args: ["-s"], code } });
  assert.equal(result.status, "passed", result.stderr);
  const { env, realHome, cwd } = JSON.parse(result.stdout);
  assertClean(env);
  assert.equal(realHome, cwd);
});
