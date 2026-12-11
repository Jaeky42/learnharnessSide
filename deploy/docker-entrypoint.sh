#!/bin/sh
# Container start (side-tutor fork, docs/fork/server.md). HOME is /data/home
# on the persistent volume, so Claude Code (the CLI) and its login survive
# LearnHarness image updates. First start installs Claude Code in the
# background; later starts ask it to update itself. LearnHarness starts
# straight away either way; Settings shows "isn't installed yet" until done.
mkdir -p "$HOME/.local/bin"

# A new account's copy (multi-account; docs/fork/plans/multi-account-plan.md): the maker
# sets LH_SEED_WORKER_CONCURRENCY, and a volume with no settings.json yet gets
# "helpers at once" at that number, in the shape the app writes
# (src/store/settings.ts: version 1, tab-indented, no trailing newline). An
# existing file is never touched; a value that isn't a positive whole number
# is ignored (no leading zero, at most four digits).
seed="${LH_SEED_WORKER_CONCURRENCY:-}"
case "$seed" in
	''|*[!0-9]*|0|0[0-9]*|[0-9][0-9][0-9][0-9][0-9]*) ;;
	*)
		settings_file="${LH_DATA_DIR:-/data/data}/settings.json"
		if [ ! -e "$settings_file" ] && mkdir -p "$(dirname "$settings_file")"; then
			printf '{\n\t"version": 1,\n\t"agent": {\n\t\t"workerRequestConcurrency": %s\n\t}\n}' "$seed" >"$settings_file.seed-$$" \
				&& mv "$settings_file.seed-$$" "$settings_file" \
				|| rm -f "$settings_file.seed-$$"
		fi
		;;
esac

if [ ! -x "$HOME/.local/bin/claude" ]; then
	(
		# Download first: in `curl | bash` a failed download still "succeeds".
		if curl -fsSL https://claude.ai/install.sh -o "$HOME/claude-install.sh" >"$HOME/claude-install.log" 2>&1 \
			&& bash "$HOME/claude-install.sh" >>"$HOME/claude-install.log" 2>&1 \
			&& [ -x "$HOME/.local/bin/claude" ]; then
			echo "[LearnHarness] Claude Code installed."
		else
			echo "[LearnHarness] Claude Code could not be installed; see $HOME/claude-install.log on the data volume. It will try again on the next start."
		fi
		rm -f "$HOME/claude-install.sh"
	) &
else
	("$HOME/.local/bin/claude" update >/dev/null 2>&1 &)
fi

# Antigravity CLI (`agy`): update whenever installed (Owner or invited member that
# installed it on demand); only install at boot on Owner/single-copy containers
# (no LH_ACCOUNT_TAG) so invited containers save ~338 MB until clicked in Settings.
if [ -x "$HOME/.local/bin/agy" ]; then
	("$HOME/.local/bin/agy" update >/dev/null 2>&1 &)
elif [ -z "${LH_ACCOUNT_TAG:-}" ]; then
	(
		if curl -fsSL https://antigravity.google/cli/install.sh -o "$HOME/agy-install.sh" >"$HOME/agy-install.log" 2>&1 \
			&& bash "$HOME/agy-install.sh" --dir "$HOME/.local/bin" >>"$HOME/agy-install.log" 2>&1 \
			&& [ -x "$HOME/.local/bin/agy" ]; then
			echo "[LearnHarness] Antigravity CLI installed."
		else
			echo "[LearnHarness] Antigravity CLI could not be installed; see $HOME/agy-install.log on the data volume. It will try again on the next start."
		fi
		rm -f "$HOME/agy-install.sh"
	) &
fi

# Obsidian's sync program (obsidian-headless, `ob`; cloud sync Phase 4). Its
# licence doesn't allow shipping it inside this public image, so it is
# installed onto the volume here, at the one version LearnHarness was tested
# with (src/core/obsidian-sync.ts OB_VERSION; a test keeps the two equal).
# Settings → Obsidian shows "still installing" until it is there.
OB_VERSION="0.0.14"
if [ "$("$HOME/.local/bin/ob" --version 2>/dev/null)" != "$OB_VERSION" ]; then
	(
		tries=0
		until npm install -g --prefix "$HOME/.local" --cache /tmp/npm-cache --no-audit --no-fund --loglevel=error \
			--allow-scripts=better-sqlite3 "obsidian-headless@$OB_VERSION" >"$HOME/ob-install.log" 2>&1 \
			&& [ "$("$HOME/.local/bin/ob" --version 2>/dev/null)" = "$OB_VERSION" ]; do
			tries=$((tries + 1))
			if [ "$tries" -ge 5 ]; then
				echo "[LearnHarness] Obsidian's sync program could not be installed; see $HOME/ob-install.log on the data volume. It will try again on the next start."
				exit 0
			fi
			sleep 60
		done
		echo "[LearnHarness] Obsidian's sync program installed."
	) &
fi
exec node server.js
