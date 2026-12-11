#!/usr/bin/env bash
set -euo pipefail

cd /var/www/salesnergy
export PATH="/opt/node22/bin:$PATH"
export SALESNERGY_MARKETING_URL=https://salesnergy.io
export SALESNERGY_COMPANY_URL=https://app.salesnergy.io
export SALESNERGY_API_URL=http://127.0.0.1:4000

if [[ ! -f .env ]]; then
  echo 'Complete step 3 and save /var/www/salesnergy/.env first.' >&2
  exit 1
fi

pnpm build --filter=@salesnergy/web --filter=@salesnergy/admin --filter=@salesnergy/website

service_user=$(id -un)
if [[ $service_user == root ]]; then
  service_user=www-data
fi
service_group=$(id -gn "$service_user")
sudo install -d -m 0700 -o "$service_user" -g "$service_group" /srv/salesnergy/uploads
sudo install -d -m 0750 -o "$service_user" -g "$service_group" apps/website/.next/cache
sudo install -d -m 0700 /etc/salesnergy

{
  grep -E '^(DATABASE_URL|DATABASE_PLATFORM_URL|REDIS_URL|JWT_ACCESS_SECRET|JWT_REFRESH_SECRET|TWO_FACTOR_ENCRYPTION_KEY|SMTP_HOST|SMTP_PORT|SMTP_SECURE|SMTP_USER|SMTP_PASSWORD|MAIL_FROM)=' .env
  printf '%s\n' NODE_ENV=production API_HOST=127.0.0.1 API_PORT=4000 STORAGE_PATH=/srv/salesnergy/uploads "WEB_APP_URL=$SALESNERGY_COMPANY_URL"
} | sudo sh -c 'umask 077; cat > /etc/salesnergy/api.env'
{
  grep -E '^(DATABASE_URL|REDIS_URL)=' .env
  printf '%s\n' NODE_ENV=production STORAGE_PATH=/srv/salesnergy/uploads
} | sudo sh -c 'umask 077; cat > /etc/salesnergy/worker.env'
printf 'SALESNERGY_MARKETING_URL=%s\nSALESNERGY_COMPANY_URL=%s\nSALESNERGY_API_URL=%s\n' \
  "$SALESNERGY_MARKETING_URL" "$SALESNERGY_COMPANY_URL" "$SALESNERGY_API_URL" \
  | sudo sh -c 'umask 077; cat > /etc/salesnergy/website.env'

services=(salesnergy-api salesnergy-worker salesnergy-website)
for service in "${services[@]}"; do
  sed "s/^User=salesnergy$/User=$service_user/" "deploy/systemd/$service.service" \
    | sudo tee "/etc/systemd/system/$service.service" >/dev/null
done
sudo systemctl daemon-reload
sudo systemctl enable "${services[@]}"
sudo systemctl restart "${services[@]}"
curl -fsS --retry 8 --retry-connrefused --retry-delay 1 "$SALESNERGY_API_URL/ready"
printf '\n'
curl -fsSI --retry 8 --retry-connrefused --retry-delay 1 http://127.0.0.1:5175/
