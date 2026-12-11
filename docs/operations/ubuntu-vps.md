# Salesnergy ko Ubuntu VPS par run karein

Yeh guide **Ubuntu 24.04 LTS** ke liye hai. Commands VPS par apne sudo wale SSH user se chalayein. Example domains `salesnergy.example`, `app.salesnergy.example` aur `admin.salesnergy.example` ko apne domains se badlein aur DNS mein teeno ko VPS ke IP par point karein. [Docker Compose setup](docker-nginx-vps.md)

## 1. `/var/www` mein clone karein

```bash
sudo apt update && sudo apt install -y git
sudo install -d -m 0755 -o "$(id -un)" -g "$(id -gn)" /var/www/salesnergy
git clone --branch main https://github.com/zahid-jamali/salesnergy.git /var/www/salesnergy
cd /var/www/salesnergy
```

Agar repository private hai to VPS ke GitHub login ko repository ka **read access** dein. Is directory ka owner aapka SSH user rahega. App services apne `salesnergy` user se chalengi.

## 2. Dependencies install karein

```bash
sudo apt install -y ca-certificates curl openssl xz-utils postgresql-16 redis-server nginx certbot
```

Node.js 22 LTS ko `/opt/node22` mein install karein. Neeche `v22.24.0` use ki gayi hai. Update karte waqt official download page se current patched `22.x` version lein. [Node.js 22.24.0 release](https://nodejs.org/en/blog/release/v22.24.0/)

```bash
(
  set -e
  node_version=v22.24.0
  case "$(uname -m)" in
    x86_64) node_arch=x64 ;;
    aarch64) node_arch=arm64 ;;
    *) echo 'Unsupported VPS architecture'; exit 1 ;;
  esac
  cd "$(mktemp -d)"
  archive="node-$node_version-linux-$node_arch.tar.xz"
  curl -fsSLO "https://nodejs.org/dist/$node_version/$archive"
  curl -fsSLO "https://nodejs.org/dist/$node_version/SHASUMS256.txt"
  grep -F "  $archive" SHASUMS256.txt | sha256sum --check
  sudo install -d -m 0755 /opt/node22
  sudo tar -xJf "$archive" -C /opt/node22 --strip-components=1
)
export PATH="/opt/node22/bin:$PATH"
sudo /opt/node22/bin/node /opt/node22/bin/corepack enable --install-directory /opt/node22/bin
node -v
pnpm -v
pnpm install --frozen-lockfile
```

## 3. PostgreSQL, Redis aur migrations

```bash
sudo systemctl enable --now postgresql redis-server
sudo -u postgres psql -c '\password postgres'
```

Prompt par fresh PostgreSQL server ka admin password set karein. Redis ke liye `openssl rand -hex 32` se alag password banayein. `sudo nano /etc/redis/redis.conf` mein existing settings ko `bind 127.0.0.1 -::1`, `protected-mode yes`, `appendonly yes`, `maxmemory-policy noeviction` aur `requirepass YOUR_REDIS_PASSWORD` par set karein. `YOUR_REDIS_PASSWORD` ki jagah apna generated password likhein. Phir `sudo systemctl restart redis-server` chalayein.

```bash
(umask 077; test -e .env || cp deploy/.env.production.example .env)
chmod 600 .env
nano .env
```

- `.env` mein PostgreSQL admin aur Redis ke abhi set kiye hue passwords daalein. Owner, app aur platform roles ke liye teen alag passwords generate karein. `pnpm db:setup` yeh roles banayega. Passwords ke liye `openssl rand -hex 32` separate runs mein use karein.
- Dono JWT secrets ke liye bhi `openssl rand -hex 32` alag runs mein chalayein. 2FA key ke liye `openssl rand -base64 32` use karein aur is key ka secure backup rakhein.
- `WEB_APP_URL` mein company portal ka HTTPS URL daalein. SMTP mein apne email provider ki settings daalein. SMTP password mein URL encoding ki zaroorat nahi hai. Database aur Redis URLs ke liye hex passwords seedhe paste ho jate hain.

```bash
pnpm db:setup
pnpm db:migrate
pnpm platform:create-superuser
```

Superuser command mein apna naam, email, password aur authenticator code dein. Recovery codes secure jagah save karein. Fresh production database ke liye `pnpm db:seed` skip karein. Paid billing se pehle approved bank account provision karne ka tareeqa operations guide mein hai. [Billing aur launch](docker-nginx-vps.md#2-build-and-start-the-application)

## 4. Build aur app services start karein

Pehli do URLs ko apne domains se badlein.

```bash
export SALESNERGY_MARKETING_URL=https://salesnergy.example
export SALESNERGY_COMPANY_URL=https://app.salesnergy.example
export SALESNERGY_API_URL=http://127.0.0.1:4000
pnpm build --filter=@salesnergy/web --filter=@salesnergy/admin --filter=@salesnergy/website

id -u salesnergy >/dev/null 2>&1 || sudo useradd --system --user-group --no-create-home --shell /usr/sbin/nologin salesnergy
sudo install -d -m 0700 -o salesnergy -g salesnergy /srv/salesnergy/uploads
sudo install -d -m 0750 -o salesnergy -g salesnergy apps/website/.next/cache
sudo install -d -m 0700 /etc/salesnergy

grep -Ev '^DATABASE_(ADMIN|MIGRATION)_URL=' .env | sudo sh -c 'umask 077; cat > /etc/salesnergy/api.env'
grep -E '^(NODE_ENV|DATABASE_URL|REDIS_URL|STORAGE_PATH)=' .env | sudo sh -c 'umask 077; cat > /etc/salesnergy/worker.env'
printf 'SALESNERGY_MARKETING_URL=%s\nSALESNERGY_COMPANY_URL=%s\nSALESNERGY_API_URL=%s\n' \
  "$SALESNERGY_MARKETING_URL" "$SALESNERGY_COMPANY_URL" "$SALESNERGY_API_URL" \
  | sudo sh -c 'umask 077; cat > /etc/salesnergy/website.env'

sudo install -m 0644 deploy/systemd/*.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now salesnergy-api salesnergy-worker salesnergy-website
curl -fsS http://127.0.0.1:4000/ready
curl -fsSI http://127.0.0.1:5175/
sudo ss -lnt '( sport = :4000 or sport = :5175 or sport = :5432 or sport = :6379 )'
```

`/ready` ka successful response PostgreSQL, Redis aur uploads ki access confirm karta hai. `ss` mein in ports ke liye `127.0.0.1` ya `::1` hona chahiye. Startup issue ke liye `sudo journalctl -u salesnergy-api -u salesnergy-worker -u salesnergy-website -n 80 --no-pager` chalayein. Reboot par systemd services start kar dega.

## 5. nginx file aur HTTPS

VPS firewall mein inbound TCP `80` aur `443` allow karein. Pehle port 80 par ACME challenge setup karein. Is example mein domain placeholders badlein.

```bash
sudo install -d -m 0755 /var/www/acme
sudo tee /etc/nginx/conf.d/salesnergy-bootstrap.conf >/dev/null <<'NGINX'
server {
    listen 80;
    listen [::]:80;
    server_name salesnergy.example app.salesnergy.example admin.salesnergy.example;
    location ^~ /.well-known/acme-challenge/ { root /var/www/acme; }
    location / { return 404; }
}
NGINX
sudo systemctl enable --now nginx
sudo nginx -t && sudo systemctl reload nginx
sudo certbot certonly --webroot -w /var/www/acme --cert-name salesnergy \
  -d salesnergy.example -d app.salesnergy.example -d admin.salesnergy.example
```

Ab nginx ki final file banayein. `sed` build folders ko `/var/www` wale clone par point karta hai. `nano` mein teeno example domains replace karein.

```bash
sed -e 's#/srv/salesnergy/portal/web#/var/www/salesnergy/apps/web/dist#g' \
    -e 's#/srv/salesnergy/portal/admin#/var/www/salesnergy/apps/admin/dist#g' \
    deploy/nginx.conf.example | sudo tee /etc/nginx/conf.d/salesnergy.conf >/dev/null
sudo nano /etc/nginx/conf.d/salesnergy.conf
sudo mv /etc/nginx/conf.d/salesnergy-bootstrap.conf /etc/nginx/salesnergy-bootstrap.saved
sudo nginx -t && sudo systemctl reload nginx
sudo install -d /etc/letsencrypt/renewal-hooks/deploy
printf '#!/bin/sh\nsystemctl reload nginx\n' | sudo tee /etc/letsencrypt/renewal-hooks/deploy/reload-nginx >/dev/null
sudo chmod 0755 /etc/letsencrypt/renewal-hooks/deploy/reload-nginx
sudo systemctl enable --now certbot.timer
sudo certbot renew --dry-run
```

HTTPS par teeno domains kholein. Admin portal mein apne new account se 2FA test karein. Public signup nginx mein band hai jab tak production SMS provider, approved policies aur real verification test ready na hon. Pilot se pehle backup, restore aur monitoring check karein. [Launch checks](phase-1-launch.md) · [Certbot guide](https://eff-certbot.readthedocs.io/en/stable/using.html)
