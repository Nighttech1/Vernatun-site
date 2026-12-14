#!/usr/bin/env bash
# Run as root on the existing Vernatun VPS, from a verified release of these files.
set -euo pipefail
cd "$(dirname "$0")"
root=/opt/vernatun-site-publisher
spool=/var/lib/vernatun-articles
state=/var/lib/vernatun-site-publisher
site=/var/www/vernatunspeakclub.com
unit=/etc/systemd/system/vernatun-site-publisher
uid=$(id -u vernatun-bot)
test "$uid" -gt 0
[[ "$(realpath "$site")" == /opt/vernatun-web/releases/*/web ]]
test -f /opt/vernatun-web/github-deploy.lock
for file in articles.html sitemap.xml articles/releases.json articles/rss.xml; do test -s "$site/$file"; done
grep -Fq '<!-- ARTICLES:START -->' "$site/articles.html"
grep -Fq '<!-- ARTICLES:START -->' "$site/sitemap.xml"
grep -Fq '</language>' "$site/articles/rss.xml"
node --check receiver.mjs
groupadd --system -f vernatun-articles
if [ ! -e "$spool" ]; then install -d -m2750 -o vernatun-bot -g vernatun-articles "$spool"; fi
test -d "$spool"
test ! -L "$spool"
runuser -u vernatun-bot -- test -w "$spool"
install -d -m700 "$state"
install -d -m755 "$root"
tmp=$(mktemp -d "$root/release-XXXXXXXX")
chmod 755 "$tmp"
install -m644 receiver.mjs factory.mjs distribution.mjs lib.mjs "$tmp/"
backup=$(mktemp -d /var/backups/vernatun-site-publisher-XXXXXXXX)
previous=$(readlink "$root/current" || true)
for part in service timer; do
  if [ -f "$unit.$part" ]; then cp -a "$unit.$part" "$backup/$part"; fi
done
rollback() {
  trap - ERR; set +e
  systemctl disable --now vernatun-site-publisher.timer
  for part in service timer; do
    if [ -e "$backup/$part" ]; then cp -a "$backup/$part" "$unit.$part"; else rm -f "$unit.$part"; fi
  done
  if [ -n "$previous" ]; then ln -sfn "$previous" "$root/current"; else rm -f "$root/current"; fi
  systemctl daemon-reload
  if [ -f "$unit.timer" ]; then systemctl enable --now vernatun-site-publisher.timer; fi
  echo "Receiver installation rolled back"
  exit 1
}
trap rollback ERR
if [ -e "$unit.timer" ]; then systemctl stop vernatun-site-publisher.timer; fi
ln -sfn "$tmp" "$root/current"
cat >"$unit.service" <<SERVICE
[Unit]
Description=Vernatun website approved article and Dzen RSS receiver
After=network-online.target
[Service]
Type=oneshot
ExecStart=/usr/bin/flock -w 45 /opt/vernatun-web/github-deploy.lock /usr/bin/node $root/current/receiver.mjs $uid
TimeoutStartSec=6min
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
PrivateDevices=true
ProtectKernelTunables=true
ProtectKernelModules=true
ProtectControlGroups=true
NoNewPrivileges=true
CapabilityBoundingSet=CAP_DAC_OVERRIDE CAP_SETUID
ReadWritePaths=/opt/vernatun-web/releases /opt/vernatun-web/github-deploy.lock $spool $state
RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6
UMask=0022
SERVICE
cat >"$unit.timer" <<'TIMER'
[Unit]
Description=Check Vernatun article decisions every 30 seconds
[Timer]
OnBootSec=45s
OnUnitInactiveSec=30s
AccuracySec=2s
[Install]
WantedBy=timers.target
TIMER
systemctl daemon-reload
systemctl start vernatun-site-publisher.service
journalctl -u vernatun-site-publisher.service -n 12 -o cat | grep -E '^ARTICLE_RECEIVER [0-9]+ published, [0-9]+ blocked' | tail -1
systemctl enable --now vernatun-site-publisher.timer
systemctl is-active --quiet vernatun-site-publisher.timer
trap - ERR
echo "ARTICLE_RECEIVER_INSTALLED"

