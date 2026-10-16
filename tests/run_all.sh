#!/usr/bin/env bash
# Construye cipher.html y ejecuta todas las pruebas.
set -euo pipefail
cd "$(dirname "$0")/.."
python3 build.py
python3 tests/test_cli.py
python3 tests/test_browser.py
