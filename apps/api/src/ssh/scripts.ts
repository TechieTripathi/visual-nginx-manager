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

  /**
   * $1 = server name (SNI), $2 = port, $3 = address: SHA-256 fingerprint of the certificate Nginx
   * actually serves ("skip" without openssl, empty when no TLS answer).
   */
  servedCert: `command -v openssl >/dev/null 2>&1 || { echo skip; exit 0; }
case "$2" in ''|*[!0-9]*) exit 2 ;; esac
out=$(printf '' | timeout 8 openssl s_client -connect "$3:$2" -servername "$1" 2>/dev/null | openssl x509 -noout -fingerprint -sha256 2>/dev/null)
echo "\${out#*=}"`,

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

  /**
   * Read-only environment markers (FR-404), one "key=value" per line. $1 = nginx master pid (or empty).
   * Used to tell native Nginx from Docker- or hosting-panel-managed Nginx.
   */
  environment: `pid=$1
case "$pid" in ''|*[!0-9]*) pid='' ;; esac
[ -f /.dockerenv ] && echo dockerenv=1
if [ -n "$pid" ] && [ -r "/proc/$pid/cgroup" ]; then echo "cgroup=$(tr '\\n' ' ' < "/proc/$pid/cgroup")"; fi
if command -v docker >/dev/null 2>&1; then
  echo docker=1
  docker ps --format '{{.Image}}|{{.Ports}}' 2>/dev/null | head -n 50 | sed 's/^/container=/'
fi
for d in /usr/local/cpanel /usr/local/psa /home/clp /www/server/panel /usr/local/directadmin /usr/local/hestia /usr/local/ispconfig /etc/webmin /usr/local/vesta /opt/webuzo /usr/local/CyberCP; do
  [ -e "$d" ] && echo "panel=$d"
done
exit 0`,

  /** Certificate renewal (FR-409). Args: Let's Encrypt certificate names to look up. */
  certRenewal: `echo "timer=$(systemctl is-enabled certbot.timer 2>/dev/null || echo none)"
echo "snaptimer=$(systemctl is-enabled snap.certbot.renew.timer 2>/dev/null || echo none)"
echo "next=$(systemctl show -p NextElapseUSecRealtime --value certbot.timer 2>/dev/null)"
echo "snapnext=$(systemctl show -p NextElapseUSecRealtime --value snap.certbot.renew.timer 2>/dev/null)"
[ -f /etc/cron.d/certbot ] && echo cron=1
grep -qs acme.sh /etc/crontab /etc/cron.d/* /var/spool/cron/crontabs/* 2>/dev/null && echo acmesh=1
for n do
  case "$n" in *[!A-Za-z0-9._-]*|'') continue ;; esac
  [ -f "/etc/letsencrypt/renewal/$n.conf" ] && echo "renewal=$n"
done
exit 0`,

  /** For each path: "<path>\\t<size bytes>\\t<mtime epoch>" ("-" when missing). */
  logStat: `for p do
  if [ -f "$p" ]; then printf '%s\\t%s\\t%s\\n' "$p" "$(stat -c %s -- "$p")" "$(stat -c %Y -- "$p")"
  else printf '%s\\t-\\t-\\n' "$p"; fi
done`,

  /**
   * $1 = log file, $2 = lines, $3 = search (fixed string, case-insensitive; empty = none).
   * Searches only the last $2 × 20 lines, so a huge file is never read in full.
   */
  readLog: `p=$1; n=$2; q=$3
case "$n" in ''|*[!0-9]*) exit 2 ;; esac
[ -f "$p" ] || { echo "log file not found" >&2; exit 3; }
if [ -n "$q" ]; then tail -n "$((n * 20))" -- "$p" | grep -F -i -e "$q" | tail -n "$n"; else tail -n "$n" -- "$p"; fi
exit 0`,

  /** $1 = log file, $2 = bytes: the last $2 bytes (download, capped by the caller). */
  downloadLog: `case "$2" in ''|*[!0-9]*) exit 2 ;; esac
[ -f "$1" ] || { echo "log file not found" >&2; exit 3; }
tail -c "$2" -- "$1"`,

  /**
   * $1 = log file: follow new lines (survives log rotation). Stops when VNM closes stdin (the viewer
   * went away) and, as a backstop, after 30 minutes.
   */
  tailLog: `[ -f "$1" ] || { echo "log file not found" >&2; exit 3; }
timeout 1800 tail -n 0 -F -- "$1" 2>/dev/null &
t=$!
cat > /dev/null
kill "$t" 2>/dev/null
exit 0`,

  /** $1 = pid file: prints the master pid. */
  readPid: `cat -- "$1" 2>/dev/null || true`,
} as const;

export type ScriptName = keyof typeof SCRIPTS;
export const KNOWN_SCRIPTS = new Set<string>(Object.values(SCRIPTS));
