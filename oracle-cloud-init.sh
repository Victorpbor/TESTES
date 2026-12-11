#!/bin/bash
# Painel WIN · instalação automática numa VM Ubuntu da Oracle Cloud (Always Free).
# Cole este script em "Advanced options > Management > Cloud-init script" ao criar a instância.
# Troque só a linha da SENHA abaixo (mínimo 8 caracteres; sem aspas simples).
SENHA='TROQUE_POR_UMA_SENHA_FORTE'

set -eux
export DEBIAN_FRONTEND=noninteractive
BRANCH_URL='https://raw.githubusercontent.com/Victorpbor/TESTES/painel-servidor'

# Node 22
apt-get update
apt-get install -y curl ca-certificates gnupg debian-keyring debian-archive-keyring apt-transport-https iptables-persistent
curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
apt-get install -y nodejs

# Caddy (HTTPS automático)
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' -o /etc/apt/sources.list.d/caddy-stable.list
apt-get update
apt-get install -y caddy

# Programa do painel
useradd --system --home /opt/painel-win --shell /usr/sbin/nologin painel || true
mkdir -p /opt/painel-win/dados
curl -fsSL "$BRANCH_URL/painel-servidor.js" -o /opt/painel-win/painel-servidor.js
curl -fsSL "$BRANCH_URL/painel-win-tempo-real.html" -o /opt/painel-win/painel-win-tempo-real.html
printf 'PAINEL_SENHA=%s\n' "$SENHA" > /opt/painel-win/senha.env
chmod 600 /opt/painel-win/senha.env
chown -R painel:painel /opt/painel-win

cat > /etc/systemd/system/painel-win.service <<'EOF'
[Unit]
Description=Painel WIN servidor
After=network-online.target
Wants=network-online.target

[Service]
WorkingDirectory=/opt/painel-win
ExecStart=/usr/bin/node /opt/painel-win/painel-servidor.js
Environment=PORT=8080
Environment=DATA_DIR=/opt/painel-win/dados
Environment=TZ=America/Sao_Paulo
EnvironmentFile=/opt/painel-win/senha.env
Restart=always
RestartSec=5
User=painel

[Install]
WantedBy=multi-user.target
EOF

# Atualizar depois: sudo painel-atualizar
cat > /usr/local/bin/painel-atualizar <<EOF
#!/bin/bash
set -e
curl -fsSL "$BRANCH_URL/painel-servidor.js" -o /opt/painel-win/painel-servidor.js
curl -fsSL "$BRANCH_URL/painel-win-tempo-real.html" -o /opt/painel-win/painel-win-tempo-real.html
chown painel:painel /opt/painel-win/*.js /opt/painel-win/*.html
systemctl restart painel-win
EOF
chmod 755 /usr/local/bin/painel-atualizar

# Portas 80 e 443 no firewall da própria VM (as imagens da Oracle bloqueiam por padrão)
iptables -I INPUT -p tcp --dport 80 -j ACCEPT
iptables -I INPUT -p tcp --dport 443 -j ACCEPT
netfilter-persistent save

# Endereço com HTTPS sem precisar de domínio: <ip-com-tracos>.sslip.io
IP=$(curl -fsS https://api.ipify.org)
HOST="${IP//./-}.sslip.io"
cat > /etc/caddy/Caddyfile <<EOF
$HOST {
  reverse_proxy localhost:8080
}
EOF
echo "https://$HOST" > /opt/painel-win/endereco.txt

systemctl daemon-reload
systemctl enable --now painel-win
systemctl restart caddy
