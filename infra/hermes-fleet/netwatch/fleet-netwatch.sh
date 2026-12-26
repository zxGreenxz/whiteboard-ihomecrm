#!/usr/bin/env bash
# Canh mạng cho MỌI sidecar Hermes (nhãn com.ihomecrm.component=hermes-sidecar), thay cho hermes-owner-netwatch.sh vốn chỉ biết một
# container. Sidecar dùng chung network namespace với worker Zalo: worker bị Docker dựng lại (cùng ID) thì sidecar mất mạng tới nhà
# cung cấp model cho tới khi được `docker restart`. Worker bị THAY (ID mới) đã có reconnect.mjs ở ExecStartPre.
# Chỉ restart khi host gọi được nhà cung cấp mà trong container không gọi được ở HAI lần đo cách nhau RETRY_SLEEP giây.
set -u
PROBE_URL="${PROBE_URL:-http://172.17.0.1:20128/v1/models}"
HOST_URL="${HOST_URL:-http://127.0.0.1:20128/v1/models}"
WORKER="${WORKER:-ihome-zalo-worker}"
DOCKER="${DOCKER:-docker}"; CURL="${CURL:-curl}"; LOGGER="${LOGGER:-logger}"; RETRY_SLEEP="${RETRY_SLEEP:-20}"
TAG=ihome-hermes-fleet-netwatch
inner() { "$DOCKER" exec "$1" sh -c "curl -s -m 10 -o /dev/null -w '%{http_code}' $PROBE_URL" 2>/dev/null; }

# Nhà cung cấp hỏng từ phía host: không phải việc của bộ canh này.
[ ! -d /run/ihome-hermes-fleet.lock ] || exit 0
[ "$("$CURL" -s -m 10 -o /dev/null -w '%{http_code}' "$HOST_URL" 2>/dev/null)" = 200 ] || exit 0
worker_id="$("$DOCKER" inspect --format '{{.Id}}' "$WORKER" 2>/dev/null)" || exit 0
bad=""
for name in $("$DOCKER" ps --filter "label=com.ihomecrm.component=hermes-sidecar" --filter status=running --format '{{.Names}}'); do
  # Tên lạ không bao giờ được đưa vào lệnh.
  [[ "$name" =~ ^[a-z0-9][a-z0-9_.-]{0,62}$ ]] || continue
  [[ "$name" =~ -(old|da-go)-[0-9]{8}T[0-9]{6}Z$ ]] && continue
  [ "$(inner "$name")" = 200 ] || bad="$bad $name"
done
[ -n "$bad" ] || exit 0
sleep "$RETRY_SLEEP"
for name in $bad; do
  [ "$(inner "$name")" = 200 ] && continue
  [ ! -d /run/ihome-hermes-fleet.lock ] || exit 0
  net="$("$DOCKER" inspect --format '{{.HostConfig.NetworkMode}}' "$name" 2>/dev/null)"
  if [ "$net" != "container:$worker_id" ] || [ "$("$DOCKER" inspect --format '{{.Id}}' "$WORKER" 2>/dev/null)" != "$worker_id" ]; then
    "$LOGGER" -p user.err -t "$TAG" "$name doi worker trong luc kiem tra, cho luot tao-lai-sidecar tiep theo"
    exit 1
  fi
  "$LOGGER" -t "$TAG" "$name mat mang toi nha cung cap model (host van goi duoc): docker restart $name"
  "$DOCKER" restart "$name" >/dev/null
done
exit 0
