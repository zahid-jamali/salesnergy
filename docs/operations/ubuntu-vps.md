# Salesnergy ko Ubuntu VPS par run karein

Yeh guide **Ubuntu 24.04 LTS** ke liye hai. Commands VPS par apne sudo wale SSH user se chalayein. Website `salesnergy.io`, company portal `app.salesnergy.io` aur admin portal `admin.salesnergy.io` par chalega. [Docker Compose setup](docker-nginx-vps.md)

## 1. `/var/www` mein clone karein

```bash
sudo apt update && sudo apt install -y git
sudo install -d -m 0755 -o "$(id -un)" -g "$(id -gn)" /var/www/salesnergy
git clone --branch main https://github.com/zahid-jamali/salesnergy.git /var/www/salesnergy
cd /var/www/salesnergy
```

Agar repository private hai to VPS ke GitHub login ko repository ka **read access** dein. Is directory ka owner aapka SSH user rahega.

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

Step 3 complete hai to yahan se shuru karein. Script aapke existing SSH user ko use karti hai. Root login ki surat mein Ubuntu ka existing `www-data` account use hota hai. API, worker aur website reboot par systemd se start honge.

```bash
cd /var/www/salesnergy
git pull --ff-only origin main
bash deploy/ubuntu-start.sh
```

Script ke end mein API aur website ka local check hoga. Startup issue ke liye `sudo journalctl -u salesnergy-api -u salesnergy-worker -u salesnergy-website -n 80 --no-pager` chalayein.

## 5. nginx aur HTTPS

`.io` DNS mein `@`, `app` aur `admin` ke `A` records VPS ke public IPv4 par point karein. `AAAA` records tab lagayein jab VPS par IPv6 bhi configured ho. Firewall mein TCP `80` aur `443` allow karein. Phir usi directory mein yeh command chalayein.

```bash
bash deploy/ubuntu-nginx.sh
```

Script teeno domains ka TLS certificate leti hai, `/etc/nginx/conf.d/salesnergy.conf` banati hai aur nginx reload karti hai. Agar Certbot email poochhe, apna email dein. `.com` milne par usay `.io` par redirect kar sakte hain.

HTTPS par teeno domains kholein. Admin portal mein apne new account se 2FA test karein. Public signup nginx mein band hai jab tak production SMS provider, approved policies aur real verification test ready na hon. Pilot se pehle backup, restore aur monitoring check karein. [Launch checks](phase-1-launch.md) · [Certbot guide](https://eff-certbot.readthedocs.io/en/stable/using.html)
