"""Stage one verified image from the paired Zalo DM for an expense voucher."""
import hashlib
import hmac
import ipaddress
import json
import os
from pathlib import Path
import re
import stat
import time
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener

MAX_BYTES = 5 * 1024 * 1024
CACHE_TTL = 24 * 3600
REF_PATTERN = r"zimg_[a-f0-9]{32}"
FORMATS = {".jpg": "image/jpeg", ".png": "image/png", ".webp": "image/webp"}


def connector_target(config):
    servers = config.get("mcp_servers") or {}
    names = [name for name in ("crm", "ihomecrm") if name in servers]
    if len(names) != 1:
        return None
    server = servers[names[0]]
    url = server.get("url", "")
    parsed = urlsplit(url)
    if (not parsed.hostname or parsed.username or parsed.password or parsed.path != "/mcp"
            or parsed.query or parsed.fragment):
        return None
    if parsed.scheme == "http":
        try:
            host = ipaddress.IPv4Address(parsed.hostname)
        except ValueError:
            return None
        if not any(host in ipaddress.IPv4Network(network) for network in
                   ("127.0.0.0/8", "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")):
            return None
    elif parsed.scheme != "https":
        return None
    bearer = (server.get("headers") or {}).get("Authorization", "")
    if not re.fullmatch(r"Bearer hc_[a-zA-Z0-9_-]{43}", bearer):
        return None
    return url + "/voucher-photo", bearer


class CachedVoucherPhotos:
    """Mint proofs only for files returned by cache_image_from_bytes_async for this DM.

    The upstream cache name contributes its 12 random hex digits. An 80-bit MAC covers
    the original bytes, creation snapshot and authenticated binding. Nothing else is
    written. A model-supplied ref can resolve only a minted, unchanged cache entry.
    """
    def __init__(self, directory, channel_token, profile, paired_uid, generation, account_id, target):
        self.directory = Path(directory)
        binding = json.dumps([profile, paired_uid, generation, account_id, *target], separators=(",", ":")).encode()
        self.key = hmac.digest(channel_token.encode(), binding, "sha256")

    def _ref(self, name, timestamp_ns, digest):
        mac = hmac.digest(self.key, f"{name}:{timestamp_ns}:{digest}".encode(), "sha256")
        return "zimg_" + name[4:16] + mac.hex()[:20]

    def issue(self, path, mime, length, digest):
        path = Path(path)
        if (path.parent != self.directory or not re.fullmatch(r"img_[a-f0-9]{12}\.(jpg|png|webp)", path.name)
                or FORMATS.get(path.suffix) != mime or not 0 < length <= MAX_BYTES
                or not re.fullmatch(r"[a-f0-9]{64}", digest)):
            return None
        info = path.lstat()
        if not stat.S_ISREG(info.st_mode) or info.st_size != length:
            return None
        return self._ref(path.name, info.st_mtime_ns, digest)

    def resolve(self, ref):
        if not isinstance(ref, str) or not re.fullmatch(REF_PATTERN, ref):
            raise ValueError("invalid_photo_ref")
        for ext, mime in FORMATS.items():
            path = self.directory / ("img_" + ref[5:17] + ext)
            try:
                if path.is_symlink():
                    continue
                descriptor = os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0))
            except OSError:
                continue
            with os.fdopen(descriptor, "rb") as source:
                info = os.fstat(source.fileno())
                if (not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or not 0 < info.st_size <= MAX_BYTES
                        or not 0 <= time.time() - info.st_mtime < CACHE_TTL):
                    continue
                data = source.read(MAX_BYTES + 1)
            digest = hashlib.sha256(data).hexdigest()
            if len(data) == info.st_size and hmac.compare_digest(ref, self._ref(path.name, info.st_mtime_ns, digest)):
                return data, mime, digest
        raise ValueError("photo_unavailable")


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def stage_photo(ref, photos, target):
    data, mime, digest = photos.resolve(ref)
    expected = {"photoRef": ref, "sha256": digest, "mime": mime, "bytes": len(data)}
    url, bearer = target
    req = Request(url, data=data, method="POST", headers={
        "Content-Type": mime, "Authorization": bearer, "X-Photo-Ref": ref})
    opener = build_opener(ProxyHandler({}), NoRedirect())
    try:
        with opener.open(req, timeout=15) as response:
            raw = response.read(2049)
            if response.status != 200 or len(raw) > 2048 or json.loads(raw) != expected:
                raise ValueError("staging_response_invalid")
    except HTTPError as ex:
        with ex:
            if ex.code in (401, 403):
                raise ValueError("staging_not_allowed") from None
            raise ValueError("staging_unavailable") from None
    except (URLError, OSError, UnicodeError, json.JSONDecodeError):
        raise ValueError("staging_unavailable") from None
    return expected
