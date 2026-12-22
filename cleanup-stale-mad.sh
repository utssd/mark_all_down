#!/usr/bin/env bash
# Shared: kill orphan MarkAllDown AppImage wrappers and unmount their FUSE
# mounts. Sourced by install-linux.sh and release.sh.
#
# An "orphan wrapper" is an outer AppImage process whose inner electron has
# already exited (zero direct children). A legitimately-running instance has
# an inner electron child and is left alone.
#
# Usage:
#   source ./cleanup-stale-mad.sh
#   cleanup_stale_mad_processes                 # default pattern
#   cleanup_stale_mad_processes "custom-pat"    # override (used by tests)

cleanup_stale_mad_processes() {
	local pattern="${1:-MarkAllDown[.]AppImage}"
	local mount_glob="${MAD_CLEANUP_MOUNT_GLOB:-/tmp/.mount_MarkAl*}"
	local killed=0 unmounted=0 pid m argv0
	local -a targets=()

	while IFS= read -r pid; do
		[[ "$pid" == "$$" || "$pid" == "$PPID" ]] && continue
		# pgrep -f also matches arguments (e.g. an editor or a file copy).
		# In normal use, verify the actual wrapper name before signalling.
		if [[ -z "${1:-}" ]]; then
			IFS= read -r -d '' argv0 2>/dev/null <"/proc/$pid/cmdline" || continue
			[[ "${argv0##*/}" == MarkAllDown.AppImage ]] || continue
		fi
		# Only exit status 1 means no children. Fail closed on pgrep errors.
		pgrep -P "$pid" >/dev/null 2>&1 && continue
		[[ $? == 1 ]] || continue
		if kill -TERM "$pid" 2>/dev/null; then
			targets+=("$pid")
			killed=$((killed + 1))
		fi
	done < <(pgrep -f -- "$pattern" 2>/dev/null || true)

	if ((killed > 0)); then
		sleep 1
		# Never escalate against a new wrapper launched during the wait.
		for pid in "${targets[@]}"; do
			pgrep -P "$pid" >/dev/null 2>&1 && continue
			[[ $? == 1 ]] || continue
			kill -KILL "$pid" 2>/dev/null || true
		done
		echo "Cleaned up $killed orphan MarkAllDown wrapper(s)."
	fi

	while IFS= read -r m; do
		[[ -d "$m" && ! -L "$m" ]] || continue
		command -v fuser >/dev/null || continue
		if ! fuser -m "$m" >/dev/null 2>&1 && fusermount -u "$m" 2>/dev/null; then
			rmdir "$m" 2>/dev/null || true
			unmounted=$((unmounted + 1))
		fi
	done < <(compgen -G "$mount_glob" || true)
	((unmounted > 0)) && echo "Unmounted $unmounted stale FUSE mount(s) under ${mount_glob%/*}/."
	return 0
}
