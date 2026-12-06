/**
 * The environment a test program runs with (side-tutor fork, decision 11 of
 * the upstream 0.8.0 merge: "an emptied environment").
 *
 * Built from an allow-list, never a deny-list: the server's environment holds
 * provider API keys (the key store copies them into process.env), the gateway
 * secret, LH_* paths and NODE_OPTIONS, and a test program is model-written.
 * Only what a program needs to start and behave normally is copied; the home
 * folders point at the run's own workspace, so a tool that wants a home gets a
 * harmless one instead of the folder that holds the app's sign-ins.
 *
 * This hides values, not files: the program still runs as the app's user.
 */

/** Copied from the parent on every platform, when set. */
const KEEP_EVERYWHERE = [
  "PATH", // finding the program and anything it starts (Windows: "Path", any casing)
  "TZ", // the time zone dates are printed in
  "LANG", // locale: text encoding and messages
  "LC_ALL", // locale override
  "LC_CTYPE", // character encoding (Python reads it for stdin/stdout)
] as const;

/** Copied from the parent on POSIX only. */
const KEEP_POSIX = [
  "TMPDIR", // where temporary files go; unset means /tmp
] as const;

/** Copied from the parent on Windows only, matched without regard to case. */
const KEEP_WINDOWS = [
  "PATHEXT", // which extensions make a command runnable (python -> python.exe)
  "SystemRoot", // system DLLs and Winsock; Python and Node fail to start without it
  "SystemDrive", // the system drive, read by system libraries
  "windir", // the Windows folder, read by older programs and runtimes
  "ComSpec", // cmd.exe, for programs that start a shell
  "TEMP", // temporary files
  "TMP", // temporary files (some runtimes read this one)
  "NUMBER_OF_PROCESSORS", // read by runtimes sizing thread pools
  "PROCESSOR_ARCHITECTURE", // read by launchers choosing a 32- or 64-bit runtime
  // The real one, not the workspace: a per-user Python (python.org's per-user
  // install, the Microsoft Store's app aliases, the Python install manager)
  // lives under it and may need it to start. It is a folder path, not a secret.
  "LOCALAPPDATA",
] as const;

/** Set to the run's workspace on every platform. */
const HOME_POSIX = ["HOME"] as const;
/** Set to the run's workspace on Windows. */
const HOME_WINDOWS = ["HOME", "USERPROFILE", "APPDATA"] as const;

function pick(parent: Readonly<Record<string, string | undefined>>, name: string, ignoreCase: boolean): [string, string] | undefined {
  if (!ignoreCase) {
    const value = parent[name];
    return typeof value === "string" ? [name, value] : undefined;
  }
  const wanted = name.toUpperCase();
  for (const [key, value] of Object.entries(parent)) {
    if (key.toUpperCase() === wanted && typeof value === "string") return [key, value];
  }
  return undefined;
}

/** The whole environment for a test program; nothing else of the parent's reaches it. */
export function testEnvironment(
  parent: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform,
  workspace: string,
): Record<string, string> {
  const windows = platform === "win32";
  const env: Record<string, string> = {};
  for (const name of [...KEEP_EVERYWHERE, ...(windows ? KEEP_WINDOWS : KEEP_POSIX)]) {
    const found = pick(parent, name, windows);
    if (found) env[found[0]] = found[1];
  }
  for (const name of windows ? HOME_WINDOWS : HOME_POSIX) env[name] = workspace;
  return env;
}
