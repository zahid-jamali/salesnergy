#!/usr/bin/env bash
set -euo pipefail

cd /var/www/salesnergy
config=/etc/nginx/conf.d/salesnergy.conf
bootstrap=/etc/nginx/conf.d/salesnergy-bootstrap.conf
if [[ ! -s apps/web/dist/index.html || ! -s apps/admin/dist/index.html ]]; then
  echo 'Run bash deploy/ubuntu-start.sh first.' >&2
  exit 1
fi

sudo install -d -m 0755 /var/www/acme
if ! sudo test -f "$config"; then
  sudo tee "$bootstrap" >/dev/null <<'NGINX'
server {
    listen 80;
    listen [::]:80;
    server_name salesnergy.io app.salesnergy.io admin.salesnergy.io;
    location ^~ /.well-known/acme-challenge/ { root /var/www/acme; }
    location / { return 404; }
}
NGINX
fi
sudo nginx -t
sudo systemctl enable --now nginx
sudo systemctl reload nginx
sudo certbot certonly --keep-until-expiring --webroot -w /var/www/acme --cert-name salesnergy \
  -d salesnergy.io -d app.salesnergy.io -d admin.salesnergy.io

sed -e 's/salesnergy\.example/salesnergy.io/g' \
    -e 's#/srv/salesnergy/portal/web#/var/www/salesnergy/apps/web/dist#g' \
    -e 's#/srv/salesnergy/portal/admin#/var/www/salesnergy/apps/admin/dist#g' \
    deploy/nginx.conf.example | sudo tee "$config" >/dev/null
if sudo test -f "$bootstrap"; then
  sudo mv "$bootstrap" /etc/nginx/salesnergy-bootstrap.saved
fi
sudo nginx -t
sudo systemctl reload nginx
sudo install -d /etc/letsencrypt/renewal-hooks/deploy
printf '#!/bin/sh\nsystemctl reload nginx\n' | sudo tee /etc/letsencrypt/renewal-hooks/deploy/reload-nginx >/dev/null
sudo chmod 0755 /etc/letsencrypt/renewal-hooks/deploy/reload-nginx
sudo systemctl enable --now certbot.timer
