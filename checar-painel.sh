#!/bin/sh
# Confere se o painel WIN está ligado e recebendo negócios durante o pregão.
# Uso: ./checar-painel.sh [endereço do /saude]   (padrão http://localhost:8090/saude)
# Imprime OK ou FALHA com o motivo. Sai com 0 se OK, 1 se FALHA (para agendar e avisar).
URL="${1:-http://localhost:8090/saude}"
JSON="$(curl -fsS -m 10 "$URL" 2>&1)" || { echo "FALHA: servidor do painel não respondeu ($JSON)"; exit 1; }
printf '%s' "$JSON" | node -e '
let t = ""; process.stdin.on("data", d => t += d).on("end", () => {
  let s; try { s = JSON.parse(t); } catch (e) { console.log("FALHA: resposta inválida do /saude"); process.exit(1); }
  if (!s.pregaoAberto) { console.log("OK: fora do horário do pregão"); return; }
  const m = [];
  if (!s.ligadoCedro) m.push("servidor não ligou à Cedro");
  if (s.conexaoPrincipal !== "aberta") m.push("conexão do " + s.contrato + ": " + s.conexaoPrincipal);
  if (s.segundosSemNegocio === null) m.push("nenhum negócio do " + s.contrato + " recebido");
  else if (s.segundosSemNegocio > 300) m.push("sem negócio do " + s.contrato + " há " + Math.round(s.segundosSemNegocio / 60) + " min");
  const sinal = (s.semSinal || []).filter(x => !/^pregão fechado/.test(x));
  if (m.length) { console.log("FALHA: " + m.join("; ") + (sinal.length ? " | sem sinal: " + sinal.join("; ") : "")); process.exit(1); }
  console.log(sinal.length ? "OK, mas sem sinal: " + sinal.join("; ") : "OK: " + s.contrato + " recebendo negócios");
});'
