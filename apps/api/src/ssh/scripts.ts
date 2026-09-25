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

  /** For each path: "<path>\\0<realpath>\\0<base64 or !>\\0". */
  readFiles: `for p do
  r=$(readlink -f -- "$p" 2>/dev/null) || r=$p
  printf '%s\\0%s\\0' "$p" "$r"
  if [ -f "$p" ] && [ -r "$p" ]; then base64 -w0 -- "$p"; else printf '!'; fi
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
grep MemTotal /proc/meminfo 2>/dev/null | tr -s ' ' | cut -d' ' -f2 || echo ?`,

  /** "systemd" when systemd manages nginx, else "direct". */
  serviceManager: `if [ -d /run/systemd/system ] && systemctl is-active --quiet nginx 2>/dev/null; then echo systemd; else echo direct; fi`,

  /** Uploads stdin to a new private temp file (as the SSH user) and prints its path. */
  upload: `umask 077
d=$(mktemp -d /tmp/vnm.XXXXXXXX) || exit 1
cat > "$d/content" || exit 1
echo "$d/content"`,

  /** $1 = uploaded temp file, $2 = destination. Atomic replace, keeping owner/group/mode of an existing file. */
  atomicWrite: `set -e
src=$1; dst=$2
case "$src" in /tmp/vnm.*/content) ;; *) echo "refusing source $src" >&2; exit 3 ;; esac
dir=$(dirname -- "$dst")
[ -d "$dir" ]
tmp="$dir/.vnm-$(basename -- "$dst").$$"
cat -- "$src" > "$tmp"
if [ -e "$dst" ]; then
  chown --reference="$dst" -- "$tmp"
  chmod --reference="$dst" -- "$tmp"
else
  chmod 0644 -- "$tmp"
fi
mv -f -- "$tmp" "$dst"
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
  cp -a -- "$dir/files$p" "$p.vnm-restore"
  mv -f -- "$p.vnm-restore" "$p"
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
  removeFiles: `for p do rm -f -- "$p"; done`,
} as const;

export type ScriptName = keyof typeof SCRIPTS;
export const KNOWN_SCRIPTS = new Set<string>(Object.values(SCRIPTS));
