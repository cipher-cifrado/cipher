#!/usr/bin/env bash
# Construye la aplicación y pasa todas las pruebas.
#   tests/todo.sh                   en Chromium
#   tests/todo.sh firefox webkit    en los navegadores que se pidan
set -euo pipefail
cd "$(dirname "$0")/.."
python3 build.py
python3 tests/test_terminal.py
python3 tests/test_cruzado.py
python3 tests/test_navegador.py "$@"
