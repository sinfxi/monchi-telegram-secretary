# استقرار منشی — Docker، Kubernetes، CI/CD و Load Balancer

این پوشه، همان برنامه‌ای را که روی Cloudflare Worker اجرا می‌شود، به‌صورت خودمیزبان
(سرور شخصی یا خوشهٔ Kubernetes) بالا می‌آورد. کد برنامه یکی است؛ فقط لایهٔ اجرا عوض می‌شود:

```
scripts/preview-server.mjs  ← همان bot.js را روی Node اجرا می‌کند (env.DB با SQLite)
        │
        ▼
   Docker image  ← multi-stage، بدون devDependencies، کاربر non-root
        │
        ├── docker compose ──► nginx (load balancer) ──► 2 × app  ──► volume مشترک
        │
        └── Kubernetes ──► ingress-nginx (load balancer) ──► Service ──► Deployment ──► PVC
```

## ۱) Docker (تک‌سرور)

```bash
cp .env.example .env          # ADMIN_PASSWORD / PANEL_SECRET / SESSION_SECRET را عوض کنید
docker compose up -d --build  # app ×2 + nginx
docker compose ps
curl -s localhost:8080/readyz
```

- تصویر: `Dockerfile` — مرحلهٔ build با Vite، مرحلهٔ runtime فقط `node:22-alpine` + `dist` + سرور.
- پورت عمومی: `8080` (nginx). خود برنامه فقط داخل شبکهٔ compose روی `45001` شنیده می‌شود.
- داده: volume نام‌دار `monchi-data` روی `/data/monchi.sqlite` (WAL).
- ریشهٔ فایل‌سیستم read-only است؛ تنها `/data` و `/tmp` نوشتنی‌اند.

## ۲) Load balancer (nginx)

`deploy/nginx/nginx.conf`:

| بخش | کار |
| --- | --- |
| `upstream monchi_app { least_conn }` | پخش درخواست بین همهٔ نسخه‌ها؛ DNS داخلی Docker هر replica را برمی‌گرداند |
| `max_fails=3 fail_timeout=10s` | نسخهٔ خراب از چرخه خارج می‌شود و بعد دوباره امتحان می‌شود |
| `proxy_next_upstream` | خطای 502/503/504 یک بار روی نسخهٔ دیگر تکرار می‌شود |
| `limit_req zone=auth` | ورود پنل: ۱۰ درخواست در دقیقه برای هر IP |
| `limit_req zone=webhook` | وبهوک تلگرام: سقف جدا تا تلگرام پشت صف ورود گیر نکند |
| `X-Forwarded-Proto/Host` | سرور آدرس عمومی را می‌شناسد و کوکی را `Secure` می‌گذارد |

بعد از زیاد‌کردن replicaها، nginx را reload کنید (نام‌های DNS در startup حل می‌شوند):

```bash
docker compose up -d --scale app=3
docker compose exec lb nginx -s reload
```

> TLS: یا nginx را با گواهی (certbot) جلوی همین فایل بگذارید، یا یک Cloudflare Tunnel /
> reverse proxy با TLS جلوی پورت ۸۰۸۰ قرار دهید و `X-Forwarded-Proto: https` بفرستد.

## ۳) Kubernetes

```bash
# ۱. رازها را بسازید (فایل secret.example فقط الگو است)
kubectl apply -f deploy/k8s/namespace.yaml
kubectl -n monchi create secret generic monchi-secrets \
  --from-literal=ADMIN_PASSWORD="$(openssl rand -base64 24)" \
  --from-literal=PANEL_SECRET="$(openssl rand -hex 12)" \
  --from-literal=SESSION_SECRET="$(openssl rand -base64 32)" \
  --from-literal=TOKEN_KEY="$(openssl rand -base64 32)" \
  --from-literal=TELEGRAM_BOT_TOKEN="123456:ABC..."

# ۲. بقیهٔ منابع (namespace/configmap/pvc/deployment/service/ingress/netpol)
kubectl apply -k deploy/k8s

# ۳. دامنه را در ingress.yaml و PRIMARY_ORIGIN در configmap.yaml عوض کنید
kubectl -n monchi get pods,svc,ingress
```

- **Load balancer خوشه** = `ingress-nginx` (TLS، محدودیت نرخ، بدنهٔ ۸ مگابایت).
  `Service` هم ترافیک را بین podها پخش می‌کند.
- **Probeها**: `/healthz` (liveness، بدون دیتابیس) و `/readyz` (readiness، با یک
  `SELECT 1` واقعی) — podی که volume ندارد ترافیک نمی‌گیرد.
- **امنیت pod**: `runAsNonRoot` (uid 10001)، `readOnlyRootFilesystem`،
  `drop: ALL`، `seccompProfile: RuntimeDefault`، بدون service-account token.
- **NetworkPolicy**: فقط ingress-nginx و monitoring به پورت 45001 دسترسی دارند؛
  خروج فقط DNS و HTTPS (برای Telegram API).

### چرا `replicas: 1`؟

SQLite یک نویسنده دارد. `ReadWriteOnce` هم اجازهٔ mount هم‌زمان روی چند نود را نمی‌دهد.
برای مقیاس افقی واقعی باید پایگاه‌داده به Postgres مهاجرت کند؛ آن‌وقت
`replicas` را بالا ببرید، `strategy` را `RollingUpdate` کنید و PVC را حذف کنید.
(روی یک هاست واحد، compose با ۲ replica و volume مشترک + WAL کار می‌کند.)

## ۴) CI/CD

| فایل | چه‌وقت | چه‌کار |
| --- | --- | --- |
| `.github/workflows/ci.yml` | هر push/PR | تست روی Linux/macOS/Windows، build تصویر، **اجرای واقعی تصویر + probe**، `compose config`، `nginx -t`، `kubeconform` |
| `.github/workflows/release.yml` | تگ `v*` | تصویر multi-arch (`amd64,arm64`) با SBOM و provenance به GHCR، سپس rollout به خوشه و rollback خودکار در صورت شکست |

فعال‌کردن استقرار خودکار:

1. `Settings → Variables → DEPLOY_ENABLED = true`
2. `Settings → Secrets → KUBE_CONFIG` = خروجی `base64 -w0 ~/.kube/config`
3. Environment `production` را با reviewer تعریف کنید (تأیید دستی انتشار).

انتشار دستی هم ساده است:

```bash
docker build -t ghcr.io/OWNER/monchi:1.0.0 .
docker push ghcr.io/OWNER/monchi:1.0.0
kubectl -n monchi set image deployment/monchi app=ghcr.io/OWNER/monchi:1.0.0
kubectl -n monchi rollout status deployment/monchi
# برگشت:
kubectl -n monchi rollout undo deployment/monchi
```

## ۵) عملیات

**پشتیبان‌گیری** (دیتابیس در حال اجرا، بدون توقف):

```bash
docker compose exec app node --experimental-sqlite -e "
  const {DatabaseSync}=require('node:sqlite');
  const db=new DatabaseSync('/data/monchi.sqlite');
  db.exec(\"VACUUM INTO '/data/backup-' + Date.now() + '.sqlite'\");
  console.log('backup written');
"
docker compose cp app:/data ./backups   # سپس فایل را جای امن ببرید
```

در Kubernetes همین کار با `kubectl exec` روی pod انجام می‌شود؛ فایل را از PVC بردارید.

**مشاهدهٔ وضعیت**

```bash
curl -s localhost:8080/healthz   # {"ok":true,"version":"1.0.0","uptime":...}
curl -s localhost:8080/readyz    # + {"db":"ok"}
docker compose logs -f app
kubectl -n monchi logs deploy/monchi -f
```

**تنظیم متغیرها** (همه از محیط خوانده می‌شوند؛ `.dev.vars` لازم نیست):

`ADMIN_PASSWORD`، `PANEL_SECRET`، `SESSION_SECRET`، `TOKEN_KEY`، `TELEGRAM_BOT_TOKEN`،
`PRIMARY_ORIGIN`، `ZARINPAL_MERCHANT_ID`، `DEMO_MODE`، `DATA_DIR`، `DB_PATH`، `TRUST_PROXY`.

**نکته‌های امنیتی**

- `.dockerignore` فایل‌های `.env`/`.dev.vars`/`*.sqlite` را از context حذف می‌کند؛
  هیچ رازی داخل ایمیج نمی‌رود.
- `PANEL_SECRET` مسیر پنل است؛ اگر لو رفت، عوضش کنید (کاربران با آدرس جدید وارد می‌شوند).
- بعد از تغییر رازها، `docker compose up -d` یا `kubectl rollout restart deploy/monchi`.
