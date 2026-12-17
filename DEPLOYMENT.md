# Deploy Jumpster with Docker and Apache

Docker Compose is a good fit for this app: it pins Node and the GDAL tools, restarts the service after reboots, and keeps the run library in a persistent Docker volume. Apache remains the public web server and handles TLS; the container port is published only on loopback.

## 1. Prepare the host

Install Docker Engine with the Compose plugin, Apache 2, and a DNS name pointing at this server. Configure TLS for that name with your existing certificate or a certificate issued by your preferred ACME client. Do not expose port 8080 through the host firewall.

From the repository root, create `.env` with the hostname users will enter in the browser. Include a port only if the public URL uses a nonstandard port:

```sh
printf '%s\n' 'JUMPSTER_ALLOWED_HOSTS=jumpster.example.org' > .env
```

Build and start the service:

```sh
docker compose up -d --build
docker compose logs -f jumpster
```

The container publishes `127.0.0.1:8080` on the host, and stores saved runs and imported simulations in the named `jumpster-data` volume. Rebuilding or replacing the container preserves that volume. Back it up with your normal Docker volume backup process. `docker compose down` preserves it; `docker compose down -v` deletes it.

## 2. Configure Apache

Enable the required modules on Ubuntu:

```sh
sudo a2enmod proxy proxy_http headers
```

Inside the TLS `<VirtualHost *:443>` for `jumpster.example.org`, add the contents of [`deploy/apache-jumpster.conf`](deploy/apache-jumpster.conf). Ensure the vhost already has its `ServerName`, certificate, and key configured. Check and reload Apache:

```sh
sudo apachectl configtest
sudo systemctl reload apache2
```

`ProxyPreserveHost On` is required: Jumpster checks that API requests use a configured hostname and that browser mutations come from that same origin. The Compose `ALLOWED_HOSTS` value must match the public `Host` value Apache preserves, without a scheme. The included configuration supports ordinary HTTP requests and long live simulation requests up to 20 minutes.

If this app is reachable from the public Internet, put it behind your organization's normal access control (for example, Apache authentication or a VPN). Anyone who can access the app can start resource-intensive live runs and delete saved runs.

## 3. Live WindNinja runs

The image includes GDAL command-line tools, Python GDAL bindings, and ecCodes utilities used by Jumpster. It does **not** bundle WindNinja or OpenFOAM: those binaries and their build-specific data files, environment, and shared libraries vary by installation. The container will serve the UI, imports, saved runs, and layers without them. Live forecasts require a WindNinja build that works inside the container.

For live forecasts, build a deployment-specific image from this Dockerfile that installs your compatible WindNinja/OpenFOAM build and its data files, then set `WINDNINJA_CLI` to its in-container executable path. Include required environment such as `WINDNINJA_DATA` (and any OpenFOAM variables) in the Compose service. Do not point `WINDNINJA_CLI` at an arbitrary host path: host paths are not visible inside a container unless mounted, and host-linked libraries may not exist in the image. Validate a small live run before offering live simulations to users. The README's **Experimental live workflow** section lists the solver and forecast requirements.

## Operations

```sh
docker compose ps
docker compose logs -f jumpster
docker compose restart jumpster
docker compose up -d --build
```

The app listens inside the container on port 8080. Set `PORT` consistently if you change it; update the Compose port mapping and Apache upstream too. For deployments at multiple hostnames, set `JUMPSTER_ALLOWED_HOSTS` to a comma-separated list.
