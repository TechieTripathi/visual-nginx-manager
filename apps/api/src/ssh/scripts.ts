/**
 * Every shell script VNM runs on a server. Scripts are fixed text; all variable data arrives as
 * positional arguments ("$1", "$@"), quoted by `shq`. `Remote.run` refuses `sh -c` with any
 * script that is not in this file.
 */

export const SCRIPTS = {
  /** Prints the path of the nginx binary. */
  findNginx: `for p in /usr/sbin/nginx /usr/local/sbin/nginx /usr/local/nginx/sbin/nginx /usr/bin/nginx; do
  if [ -x "$p" ]; then echo "$p"; exit 0; fi
done
command -v nginx || exit 127`,

  /**
   * For each path: "<path>\\0<realpath>\\0<content>\\0" where content is base64 for a readable regular file,
   * "!missing" when nothing exists at the path, and "!other" for anything else (directory, dangling link, unreadable).
   */
  readFiles: `for p do
  r=$(readlink -f -- "$p" 2>/dev/null) || r=$p
  printf '%s\\0%s\\0' "$p" "$r"
  if [ -f "$p" ] && [ -r "$p" ]; then base64 -w0 -- "$p"
  elif [ -e "$p" ] || [ -L "$p" ]; then printf '!other'
  else printf '!missing'; fi
  printf '\\0'
done`,

  /** NUL-separated regular files and symlinks directly inside each directory. */
  listDirs: `for d do
  if [ -d "$d" ]; then find "$d" -mindepth 1 -maxdepth 1 \\( -type f -o -type l \\) -print0; fi
done
exit 0`,

  systemInfo: `hostname
uname -srm
( . /etc/os-release 2>/dev/null && echo "$PRETTY_NAME" ) || echo unknown
nproc 2>/dev/null || echo ?
cut -d' ' -f1 /proc/uptime 2>/dev/null || echo ?
grep MemTotal /proc/meminfo 2>/dev/null | tr -s ' ' | cut -d' ' -f2 || echo ?
hostname -I 2>/dev/null || echo`,

  /** "systemd" when systemd manages nginx, else "direct". */
  serviceManager: `if [ -d /run/systemd/system ] && systemctl is-active --quiet nginx 2>/dev/null; then echo systemd; else echo direct; fi`,

  /** Uploads stdin to a new private temp file (as the SSH user) and prints its path. */
  upload: `umask 077
d=$(mktemp -d /tmp/vnm.XXXXXXXX) || exit 1
cat > "$d/content" || exit 1
echo "$d/content"`,

  /**
   * $1 = uploaded temp file, $2 = destination, $3 = mode for a new file (0644 or 0600).
   * Atomic replace, keeping owner/group/mode of an existing file.
   * The temp file lives in a fresh root-only directory (mktemp -d), so nothing pre-planted in the target
   * directory (e.g. a symlink) can redirect the root write.
   */
  atomicWrite: `set -e
src=$1; dst=$2; mode=\${3:-0644}
case "$src" in /tmp/vnm.*/content) ;; *) echo "refusing source $src" >&2; exit 3 ;; esac
case "$mode" in 0644|0600) ;; *) echo "refusing mode $mode" >&2; exit 5 ;; esac
dir=$(dirname -- "$dst")
[ -d "$dir" ] && [ ! -L "$dir" ]
if [ -e "$dst" ] && [ ! -f "$dst" -o -L "$dst" ]; then echo "$dst is not a regular file" >&2; exit 4; fi
td=$(mktemp -d "$dir/.vnm-XXXXXXXX")
trap 'rm -rf -- "$td"' EXIT
cat -- "$src" > "$td/f"
if [ -e "$dst" ]; then
  chown --reference="$dst" -- "$td/f"
  chmod --reference="$dst" -- "$td/f"
else
  chmod "$mode" -- "$td/f"
fi
mv -fT -- "$td/f" "$dst"
rm -rf -- "$(dirname -- "$src")"`,

  /** $1 = backup dir, rest = files to copy (paths preserved, cp -a keeps owner/mode). */
  backup: `set -e
dir=$1; shift
mkdir -p -m 0700 -- "$dir/files"
for p do
  if [ -e "$p" ]; then
    mkdir -p -- "$dir/files$(dirname -- "$p")"
    cp -a -- "$p" "$dir/files$p"
  fi
done`,

  /** $1 = backup dir, then files to restore, then "--", then created files/symlinks to remove. */
  restore: `set -e
dir=$1; shift
while [ "$#" -gt 0 ] && [ "$1" != "--" ]; do
  p=$1; shift
  td=$(mktemp -d "$(dirname -- "$p")/.vnm-XXXXXXXX")
  cp -a -- "$dir/files$p" "$td/f"
  mv -fT -- "$td/f" "$p"
  rmdir -- "$td"
done
[ "$#" -gt 0 ] && shift
for p do rm -f -- "$p"; done`,

  /** $1 = backup root, $2 = how many to keep (newest first). */
  pruneBackups: `cd -- "$1" 2>/dev/null || exit 0
ls -1t | tail -n +$(($2 + 1)) | while IFS= read -r d; do rm -rf -- "$1/$d"; done`,

  /** $1 = error log path: last 50 lines. */
  tailErrorLog: `tail -n 50 -- "$1" 2>/dev/null || true`,

  /** $1 = domain, $2 = port, $3 = address, $4 = http|https. Prints the HTTP status code (000 = no response). */
  httpCheck: `command -v curl >/dev/null 2>&1 || { echo skip; exit 0; }
case "$4" in http|https) ;; *) exit 2 ;; esac
curl -sk -o /dev/null -w '%{http_code}' --max-time 5 --resolve "$1:$2:$3" "$4://$1:$2/" || true`,

  /** Removes a file or symlink VNM created or is deleting (paths validated by the caller). */
  removeFiles: `set -e
for p do rm -f -- "$p"; done`,

  /** $1 = link target, $2 = link path. Fails if anything already exists at $2. */
  symlink: `ln -sT -- "$1" "$2"`,

  /** $1 = mode (0700 or 0755), rest = directories to create (root-owned). */
  mkdirs: `set -e
mode=$1; shift
case "$mode" in 0700|0755) ;; *) exit 5 ;; esac
for d do mkdir -p -m "$mode" -- "$d"; done`,

  /** $1 = pid file: prints the master pid. */
  readPid: `cat -- "$1" 2>/dev/null || true`,
} as const;

export type ScriptName = keyof typeof SCRIPTS;
export const KNOWN_SCRIPTS = new Set<string>(Object.values(SCRIPTS));
