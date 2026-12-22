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
	local pattern="${1:-MarkAllDown.AppImage}"
	local mount_glob="${MAD_CLEANUP_MOUNT_GLOB:-/tmp/.mount_MarkAl*}"
	local killed=0 unmounted=0 pid has_child

	for pid in $(pgrep -f "$pattern" 2>/dev/null || true); do
		# Skip this shell and its parent to avoid self-harm when tests source us
		[[ "$pid" == "$$" || "$pid" == "$PPID" ]] && continue
		has_child="$(pgrep -P "$pid" 2>/dev/null | head -1 || true)"
		if [[ -z "$has_child" ]]; then
			kill -TERM "$pid" 2>/dev/null || true
			killed=$((killed + 1))
		fi
	done

	if ((killed > 0)); then
		sleep 1
		for pid in $(pgrep -f "$pattern" 2>/dev/null || true); do
			[[ "$pid" == "$$" || "$pid" == "$PPID" ]] && continue
			has_child="$(pgrep -P "$pid" 2>/dev/null | head -1 || true)"
			[[ -z "$has_child" ]] && kill -KILL "$pid" 2>/dev/null || true
		done
		echo "Cleaned up $killed orphan MarkAllDown wrapper(s)."
	fi

	for m in $mount_glob; do
		[[ -d "$m" ]] || continue
		if ! fuser -m "$m" >/dev/null 2>&1; then
			fusermount -u "$m" 2>/dev/null || true
			rmdir "$m" 2>/dev/null || true
			unmounted=$((unmounted + 1))
		fi
	done
	((unmounted > 0)) && echo "Unmounted $unmounted stale FUSE mount(s) under ${mount_glob%/*}/."
	return 0
}
