#!/usr/bin/env bash
set -euo pipefail
printf '%s\n' 'Após validar a leitura, o monitor salvará a senha sem criptografia em .env.hoymiles.local (modo 600).'
read -rp 'Login S-Miles Enduser: ' user
read -rsp 'Senha S-Miles (oculta): ' password
printf '\n'
printf '%s\n%s\n' "$user" "$password" | node scripts/hoymiles.ts "${1:-}"
