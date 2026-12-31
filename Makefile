COMPOSE ?= $(if $(wildcard local/deployment-service/docker-compose.yml),local/deployment-service/docker-compose.yml,backend/docker-compose.yml)
RADAR_COMPOSE ?= $(if $(wildcard local/deployment-service/docker-compose.radar.yml),local/deployment-service/docker-compose.radar.yml,radar-app/docker-compose.yml)
RADAR_ENV ?= $(if $(wildcard local/deployment-service/.env),local/deployment-service/.env,)
APP_DIR := browser-app
RADAR_WEB_DIR := radar-app/web
RADAR_EXT_DIR := radar-app/extension

.PHONY: all redeploy frontend app dm status radar radar-web radar-ext radar-backend radar-status

all: redeploy

redeploy: frontend app dm status

app: frontend
	docker compose -f $(COMPOSE) up -d --build --remove-orphans app

dm: app
	docker compose -f $(COMPOSE) up -d --no-deps --force-recreate dm-service

frontend:
	npm --prefix $(APP_DIR) run build

status:
	docker compose -f $(COMPOSE) ps
	@curl -sf http://127.0.0.1:8765/api/health >/dev/null && echo "app (web+api :8765): ok" || echo "app (web+api :8765): down"

radar: radar-web radar-ext radar-backend radar-status

radar-web:
	@bash -c 'set -e; if [ -n "$(RADAR_ENV)" ] && [ -f "$(RADAR_ENV)" ]; then while IFS= read -r line; do export "$$line"; done < <(grep -E "^VITE_FIREBASE_[A-Za-z0-9_]+=" "$(RADAR_ENV)"); fi; npm --prefix $(RADAR_WEB_DIR) run build'

radar-ext:
	npm --prefix $(RADAR_EXT_DIR) run build

radar-backend:
	docker compose -f $(RADAR_COMPOSE) $(if $(RADAR_ENV),--env-file $(RADAR_ENV)) up -d --build

radar-status:
	docker compose -f $(RADAR_COMPOSE) ps
	@curl -sf http://127.0.0.1:8787/api/health >/dev/null && echo "radar (web+api :8787): ok" || echo "radar (web+api :8787): down"
