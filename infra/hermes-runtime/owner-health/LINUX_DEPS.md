# Phụ thuộc của Hermes Health trên Linux

`requirements.lock` dành cho CPython 3.12 tiêu chuẩn trên Debian Bookworm amd64
(glibc 2.36). Tệp khóa ghim một wheel và một SHA-256 cho mỗi gói. Trong 28
wheel có 24 gói Python thuần, 3 gói `cp312-cp312` manylinux 2.17 và
`cryptography` dùng `cp311-abi3` manylinux 2.34. ABI ổn định này hỗ trợ
CPython 3.12. Xem [quy ước nhãn wheel](https://packaging.python.org/en/latest/specifications/platform-compatibility-tags/).

## Chuẩn bị kho wheel

Trong thư mục chứa tệp khóa, dùng máy dựng đúng nền tảng và thư mục
`wheelhouse` trống. Chỉ bước này cần truy cập PyPI.

```sh
python3.12 -I -m pip --isolated --disable-pip-version-check --no-cache-dir download \
  --index-url https://pypi.org/simple --only-binary=:all: --require-hashes \
  -r requirements.lock --dest wheelhouse
```

## Kiểm tra ngoại tuyến

Chuyển tệp khóa và kho wheel sang môi trường thử sạch cùng nền tảng,
tắt mạng rồi chạy trong môi trường Python ảo mới.

```sh
python3.12 -I -m pip --isolated --disable-pip-version-check --no-cache-dir install \
  --no-index --find-links=wheelhouse --only-binary=:all: --require-hashes \
  -r requirements.lock
python3.12 -I -m pip check
python3.12 -I -c 'import mcp, httpx2; from cryptography.fernet import Fernet'
```

Khi đổi phiên bản, đối chiếu SHA-256 của từng wheel với [PyPI](https://docs.pypi.org/api/json/).
Kiểm lại `Requires-Python`, `Requires-Dist` và các điều kiện Linux,
kể cả `PyJWT[crypto]` do MCP yêu cầu. Giữ [kiểm tra hash của pip](https://pip.pypa.io/en/stable/topics/secure-installs/)
và kiểm tra phụ thuộc khi dựng lại.
