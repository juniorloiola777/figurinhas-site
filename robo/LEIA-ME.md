# Robô de Figurinhas

Fica escutando os grupos de WhatsApp que você escolher. Toda vez que alguém manda uma figurinha num desses grupos, o robô baixa e reenvia no seu grupo.

## Antes de tudo

- **Use um número separado (chip só pro robô).** O WhatsApp não permite robôs não oficiais e pode banir o número.
- Esse número precisa estar **dentro dos grupos de origem** e **dentro do seu grupo** (de preferência como admin, se o grupo só deixa admin mandar mensagem).
- Precisa do **Node.js 20 ou mais novo** instalado: https://nodejs.org (versão LTS).

## Instalar (PowerShell)

Abra o PowerShell **dentro da pasta do robô** e rode:

```powershell
npm install
```

## 1º uso: conectar e achar os IDs dos grupos

```powershell
npm run grupos
```

1. Aparece um QR Code no terminal.
2. No celular do número do robô: WhatsApp > **Aparelhos conectados** > **Conectar aparelho** > escaneie.
3. O robô lista todos os grupos com o nome e o **ID** (termina em `@g.us`).

## Configurar

Abra o `config.json` e preencha:

- `gruposOrigem`: IDs dos grupos de onde pegar as figurinhas (pode ser mais de um, separados por vírgula).
- `grupoDestino`: ID do seu grupo.
- `tipos`: o que copiar. `true` = copia, `false` = ignora.
  - `figurinha`, `figurinhaAnimada`, `video`, `gif`, `audio`
- `intervaloMinSegundos` / `intervaloMaxSegundos`: espera aleatória entre um envio e outro (pra não parecer robô).
- `limitePorHora`: máximo de envios por hora (0 = sem limite — não recomendado).
- `ignorarRepetidas`: não manda a mesma figurinha duas vezes.
- `enviarNoGrupo`: `true` = reenvia no seu grupo. `false` = não envia nada.
- `salvarNaPasta`: `true` = salva cada figurinha num arquivo no PC (pasta `figurinhas`).
- `pastaFigurinhas`: nome da pasta onde salvar.

## Duas contas (recomendado): principal lê, chip do robô envia

Com `"duasContas": true` no `config.json`:

- **Conta principal** (seu número): só LÊ os grupos de origem e salva as figurinhas. Nunca envia nada.
- **Conta do robô** (outro chip): só ENVIA no seu grupo.

Ao rodar, aparecem **dois QR Codes, um de cada vez**: primeiro escaneie com o WhatsApp principal, depois com o WhatsApp do chip do robô.
No `npm run grupos` aparecem duas listas: os IDs de origem saem da lista da conta principal, e o ID de destino sai da lista da conta do robô (o chip precisa estar no seu grupo).

Os logins ficam em `dados\login-principal` e `dados\login-envio`.

## Usando só o WhatsApp principal (modo "só salvar")

Se os grupos estão no seu número principal, dá pra conectar o robô nele só pra **salvar** as figurinhas no PC, sem mandar nada:

```json
"enviarNoGrupo": false,
"salvarNaPasta": true
```

Assim o robô só lê e grava arquivos. Ainda é um app não oficial conectado no seu número (existe risco), mas bem menor do que ele ficar enviando mensagens.

Dá pra mudar o `config.json` com o robô rodando: ele lê de novo a cada mensagem.

## Rodar

```powershell
npm start
```

Deixe a janela aberta. Pra desligar: `Ctrl + C`.

## Problemas comuns

- **"O WhatsApp desconectou este aparelho"**: apague a pasta `dados\login` e rode de novo pra escanear o QR.
- **Não está enviando**: confira se os IDs no `config.json` estão certos e se o número do robô pode mandar mensagem no seu grupo.
- **Quer começar do zero a lista de repetidas**: apague `dados\ja-enviadas.json`.
