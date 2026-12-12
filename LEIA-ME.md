# Painel WIN · servidor

O servidor fica ligado à API da Cedro/Bleu o pregão inteiro e roda o mesmo motor de cálculo da página. Quem abre o painel, no celular ou no computador, recebe o estado completo do pregão e depois o fluxo ao vivo. Bloquear a tela ou fechar a aba não perde nada, porque o cálculo continua no servidor.

## Arquivos

- `painel-servidor.js`: o servidor. Precisa do Node 22 ou mais novo e não tem dependências.
- `painel-win-tempo-real.html`: o painel. É o mesmo arquivo da versão que roda sozinha no navegador.
- `Dockerfile`, `fly.toml`, `render.yaml`: configurações de hospedagem.
- `painel-win.service`: para rodar num servidor Linux próprio.

## Variáveis

| Variável | Para quê |
|---|---|
| `PAINEL_SENHA` | Senha que o painel pede para entrar, com pelo menos 8 caracteres. Se ficar vazia ou ausente, o painel abre sem senha e se liga ao servidor sozinho; aí qualquer pessoa com o link vê o painel e pode trocar parâmetros e a chave da Cedro. |
| `CEDRO_KEY` | Opcional. Se você não definir, digita a chave uma vez no painel e ela fica só na memória do servidor. Nesse caso, se o servidor reiniciar, é preciso digitar de novo. |
| `CEDRO_SEM_CHAVE` | `1` quando a API da Cedro/Bleu aceita conexão sem chave (o servidor dela sem `WS_AUTH_KEY`). O painel liga sozinho, sem pedir chave. |
| `PREGAO_ABRE` / `PREGAO_FECHA` | Horário em que o servidor fica ligado à Cedro, hora de Brasília. Padrão `08:40` e `18:50`. Fora disso, e em sábado e domingo, ele desliga da Cedro e o painel mostra "pregão fechado" com os números do último pregão. |
| `PREGAO_FERIADOS` | Opcional. Dias úteis sem pregão além dos que já vêm no servidor (calendário da B3 de dez/2026 e de 2027), separados por vírgula, no formato `2028-01-01`. |
| `CONTRATO_AUTO` | `1` (padrão): o servidor escolhe sozinho o WIN e o IND vigentes e o próximo, e rola no dia seguinte ao vencimento (quarta mais próxima do dia 15 dos meses pares). `0`: usa o que estiver salvo. |
| `ROLAGEM_DIAS` | Quantos dias úteis antes do vencimento passar para o próximo contrato. Padrão `0`. |
| `PAINEL_TRAVADO` | `1`: ninguém muda parâmetros, contratos nem chave pelo painel. `0`: muda. Padrão: travado quando não há senha. |
| `PAINEL_CFG` | JSON aplicado ao ligar, por exemplo `{"basket":"PETR4, VALE3","p":{"gapMaxPct":2}}`. É assim que se muda parâmetro com o painel travado. |
| `PORT` | Porta HTTP. O padrão é 8080. |
| `DATA_DIR` | Pasta onde ficam os parâmetros e o histórico de calibração. A chave nunca é gravada nela. |
| `CEDRO_URL` | Endereço do WebSocket. O padrão é `wss://cedro-api.bleu.com.br/v1/ws`. |

## Oracle Cloud Always Free (gratuito)

1. Crie a conta em cloud.oracle.com e escolha **Brazil East (São Paulo)** como região principal. A região principal não muda depois, e a máquina gratuita só pode ser criada nela.
2. Vá em **Compute > Instances > Create instance**.
   - **Image:** Ubuntu 24.04.
   - **Shape:** VM.Standard.A1.Flex com 1 OCPU e 6 GB, ou VM.Standard.E2.1.Micro se faltar vaga no A1. As duas aparecem como "Always Free-eligible".
   - **Rede:** deixe criar a rede nova com IP público.
   - **Advanced options > Management:** cole o conteúdo de `oracle-cloud-init.sh` em "Cloud-init script", trocando a senha na linha `SENHA=`.
3. Depois de criar, abra **Networking > Virtual cloud networks**, entre na rede criada e depois na **Default Security List**. Em **Add Ingress Rules**, adicione duas regras com origem 0.0.0.0/0, protocolo TCP e portas de destino 80 e 443.
4. Espere uns 5 minutos e abra `https://<IP-com-tracos>.sslip.io`. Por exemplo, o IP 129.151.10.20 vira `https://129-151-10-20.sslip.io`.

A Oracle pode recolher uma máquina gratuita que use pouco processamento e pouca rede por 7 dias seguidos. Se isso acontecer, é só ligar a máquina de novo no console. A documentação da Oracle não deixa claro se uma conta convertida para "Pay As You Go" fica livre dessa regra.

Para atualizar o programa depois de uma mudança, rode `sudo painel-atualizar` na máquina.

## Fly.io (região São Paulo)

```
fly launch --copy-config --no-deploy
fly volumes create painel_dados --region gru --size 1
fly secrets set PAINEL_SENHA='uma-senha-forte'
fly deploy
```

Depois de publicar, abra `https://<nome-do-app>.fly.dev`, digite a senha, depois a chave da Cedro, e toque em Conectar.

## Render

Crie um Blueprint a partir do `render.yaml` e preencha `PAINEL_SENHA` no painel do Render. Use um plano pago: o gratuito desliga o servidor quando ninguém está acessando. O Render não tem região no Brasil, então o atraso até a Cedro é maior do que no Fly em São Paulo.

## Servidor Linux próprio

1. Copie `painel-servidor.js` e o HTML para `/opt/painel-win`.
2. Crie o arquivo `senha.env` com a linha `PAINEL_SENHA=...`.
3. Instale o `painel-win.service` no systemd.
4. Para o iPhone, o endereço precisa de HTTPS. Coloque um proxy com certificado na frente, por exemplo o Caddy com `reverse_proxy localhost:8080`.

## Como funciona

- O servidor zera o estado todo dia às 8h, no horário de São Paulo.
- Quem entra no painel recebe um retrato do estado inteiro do pregão e depois cada mensagem da Cedro, aplicada pelo mesmo código. Por isso o celular mostra exatamente o que o servidor calculou.
- Se a conexão do celular cair, o painel fica cinza. Ao voltar, ele reconecta sozinho e recebe o estado completo de novo.
- Mudar os parâmetros no painel e tocar em "Salvar parâmetros" altera o servidor. Se você trocar os ativos, o pregão do dia recomeça do zero.
- O endereço `/saude` mostra se o servidor está conectado e quando chegou o último negócio. Ele não mostra nenhum dado sigiloso.

## Conferir se o painel está funcionando

`./checar-painel.sh` lê o `/saude` do servidor e imprime `OK` ou `FALHA` com o motivo (servidor fora do ar, não ligou à Cedro, conexão caída ou sem negócio há mais de 5 minutos durante o pregão). Sai com código 1 quando falha, para agendar e avisar.
