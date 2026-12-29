// FORK (CI): exercise the build and cache boundary without a registry, daemon or real image.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

type Step = { uses?: string; run?: string; name?: string; id?: string; with?: Record<string, string>; if?: string };
const yaml = createRequire(import.meta.url)("js-yaml");
const root = resolve(import.meta.dirname, "..");
const read = (file: string) => readFileSync(join(root, file), "utf8");
const jobs = yaml.load(read(".github/workflows/server-image.yml")).jobs as Record<string, { steps: Step[] }>;
const steps = jobs.image!.steps;
const build = steps.find(step => step.name === "Build")!;

test("the Docker build can reuse compiler state only, with a clean default for local builds", () => {
	const docker = read("Dockerfile");
	assert.match(docker, /FROM scratch AS compiler-seed/);
	assert.match(docker, /COPY --from=compiler-seed \/ \/src\/\.next\/cache\//);
	assert.match(docker, /RUN npm ci\b.*LH_PLUGIN_SETUP_CONCURRENCY=4 .*npm run plugins:setup.*RUN npm run build.*smoke-provider-runtime.*build-server.*check-build-stamp/s);
	const output = docker.split("FROM scratch AS compiler-output\n")[1]!.split("\nFROM ")[0]!;
	assert.deepEqual(output.split("\n").filter(s => s && !s.startsWith("#")), [
		"COPY --from=build /src/.next/cache/.tsbuildinfo /.tsbuildinfo",
		"COPY --from=build /src/.next/cache/turbopack/ /turbopack/",
	]);
	const ignore = read(".dockerignore").split("\n");
	for (const path of [".next", "node_modules", "plugins/*/node_modules", "plugins/*/.sdk", "data", "auth.json", ".env*"]) {
		assert.ok(ignore.includes(path), path);
	}
	const caches = steps.filter(step => step.uses?.startsWith("actions/cache"));
	assert.equal(caches.length, 1);
	const cache = caches[0]!;
	assert.equal(cache.id, "compiler");
	assert.equal(cache.with?.path?.trim(), "${{ runner.temp }}/next-seed/.tsbuildinfo\n${{ runner.temp }}/next-seed/turbopack");
	assert.match(cache.with?.key ?? "", /next-docker-.*package-lock\.json.*plugins\/\*\/package-lock\.json.*next\.config\.ts.*tsconfig\.json.*Dockerfile/);
	assert.ok(steps.indexOf(cache) < steps.indexOf(build));
	assert.equal(build.if, undefined);
	assert.doesNotMatch(build.run!, /--(?:cache-to|push)\b/);
	assert.match(read("deploy/compose.yaml"), /^    image: caddy:2$/m);
	assert.match(build.run!, /docker pull caddy:2 &/);
	assert.deepEqual(jobs.quality!.steps.filter(s => s.uses?.startsWith("actions/cache")).map(s => [s.if, s.with?.path]),
		[["matrix.lane == 'quality'", "tsconfig.tsbuildinfo"]]);
});

test("a cold and a warm build tag the exact revision and check the ID. Only a miss exports compiler files", { skip: process.platform !== "linux" }, t => {
	const base = mkdtempSync(join(tmpdir(), "lh-ci-build-"));
	t.after(() => rmSync(base, { recursive: true, force: true }));
	const mock = `
docker() {
  case "$*" in
    "pull caddy:2") [[ "$FAIL" != pull ]] ;;
    "build "*)
      echo "$*"
      if [[ "$*" == *"--target compiler-output"* ]]; then
        mkdir -p "$RUNNER_TEMP/next-output/turbopack"
        if [[ "$FAIL" != partial ]]; then echo state > "$RUNNER_TEMP/next-output/.tsbuildinfo"; fi
        [[ "$FAIL" != export ]]
      else
        [[ "$FAIL" != build ]]
      fi ;;
    "image inspect --format {{.Id}} local/app:dev")
      if [[ "$FAIL" != empty ]]; then echo tested-id; fi
      [[ "$FAIL" != inspect ]] ;;
    *) exit 91 ;;
  esac
}
`;
	function execute(hit: boolean, failure = "") {
		const temp = mkdtempSync(join(base, "runner-"));
		const file = join(temp, "env");
		writeFileSync(file, "");
		if (failure === "partial") mkdirSync(join(temp, "next-seed"));
		const result = spawnSync("bash", ["-c", mock + build.run], {
			encoding: "utf8", timeout: 5000, cwd: temp,
			env: { NODE_ENV: "test", RUNNER_TEMP: temp, GITHUB_ENV: file, GITHUB_SHA: "123456789", IMAGE: "local/app", CHANNEL: "dev",
				GITHUB_REPOSITORY: "fork/app", VERSION: "0.9.3+1234567", CACHE_HIT: hit ? "true" : "", FAIL: failure },
		});
		return { ...result, temp, id: readFileSync(file, "utf8") };
	}
	for (const hit of [true, false]) {
		const ok = execute(hit);
		assert.equal(ok.status, 0, ok.stderr);
		assert.equal(ok.id, "TESTED_IMAGE_ID=tested-id\n");
		const args = `build --build-context compiler-seed=${ok.temp}/${hit ? "next-seed" : "empty-seed"} --build-arg LH_BUILD_VERSION=0.9.3+1234567 --build-arg LH_BUILD_HOMEPAGE=https://github.com/fork/app`;
		assert.deepEqual(ok.stdout.trim().split("\n"), [
			args + " -t local/app:dev -t local/app:dev-1234567 .",
			...(hit ? [] : [args + " --target compiler-output --output type=local,dest=" + ok.temp + "/next-output ."]),
		]);
		if (!hit) assert.ok(existsSync(join(ok.temp, "next-seed/.tsbuildinfo")));
		for (const reason of ["build", "inspect", "empty"]) {
			const failure = execute(hit, reason);
			assert.equal(failure.status, 1, reason);
			assert.equal(failure.id, "");
		}
		assert.match(execute(hit, "pull").stdout, /Compose will retry/);
	}
	for (const reason of ["export", "partial"]) {
		const miss = execute(false, reason);
		assert.equal(miss.status, 0, miss.stderr);
		assert.match(miss.stdout, /::warning::Compiler cache export unavailable/);
		assert.equal(existsSync(join(miss.temp, "next-seed")), false);
	}
});

test("both workflows reject stale version or homepage metadata even on a compiler cache hit", t => {
	const dir = mkdtempSync(join(tmpdir(), "lh-stamp-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const chunks = join(dir, ".next/static/chunks");
	mkdirSync(chunks, { recursive: true });
	const version = "0.9.77", homepage = "https://github.com/fork/app";
	const check = () => spawnSync(process.execPath, [join(root, "scripts/check-build-stamp.mjs"), dir], {
		encoding: "utf8", env: { NODE_ENV: "test", LH_BUILD_VERSION: version, LH_BUILD_HOMEPAGE: homepage },
	});
	assert.equal(check().status, 1);
	const client = (v: string, url: string) => JSON.stringify(["release-notes", "/releases/tag/v", v, url]);
	writeFileSync(join(chunks, "settings.js"), client(version, homepage));
	for (const [LH_VERSION, LH_HOMEPAGE] of [[version, homepage], ["0.9.76", homepage], [version, "other"], ["", ""]]) {
		writeFileSync(join(dir, ".next/required-server-files.json"), JSON.stringify({ config: { env: { LH_VERSION, LH_HOMEPAGE } } }));
		assert.equal(check().status, LH_VERSION === version && LH_HOMEPAGE === homepage ? 0 : 1);
	}
	writeFileSync(join(dir, ".next/required-server-files.json"), JSON.stringify({ config: { env: { LH_VERSION: version, LH_HOMEPAGE: homepage } } }));
	for (const stale of ["", client("0.9.76", homepage), client(version, "other")]) {
		writeFileSync(join(chunks, "settings.js"), stale);
		assert.equal(check().status, 1);
	}
	assert.match(read(".github/workflows/side-tutor-windows.yml"), /node scripts\/check-build-stamp\.mjs "\$payload"/);
	assert.match(read("Dockerfile"), /node scripts\/check-build-stamp\.mjs \.next\/standalone/);
});
