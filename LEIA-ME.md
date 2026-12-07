# Conect Cell — Sistema de OS (aplicativo de computador)

Programa de desktop (Windows) do sistema de Ordem de Serviço, feito com Electron.
Abre em janela própria, com ícone na área de trabalho, e funciona offline.
Os dados ficam salvos no próprio computador.

## O que você precisa (uma vez só)
1. Instalar o **Node.js LTS**: https://nodejs.org  (baixe o "LTS" e instale no padrão)
2. Abrir o **Prompt de Comando** (ou PowerShell) dentro desta pasta.

## Rodar o app (modo teste)
```
npm install
npm start
```
Isso abre o programa. Feche a janela para sair.

## Gerar o INSTALADOR (.exe) para entregar ao cliente
```
npm install
npm run dist
```
O instalador sai em **dist\Conect Cell Setup 1.0.0.exe**.
É esse arquivo que você manda/instala no notebook do cliente.
Ao instalar, cria atalho na área de trabalho e no menu iniciar, com o ícone da Conect Cell.

> Dica: gere o instalador **no Windows**. O `npm run dist:portable` cria um .exe
> que roda sem instalar (bom para testar num pendrive).

## Trocar a marca (para vender a outra assistência)
- Nome e logo: direto no app, em **Configurações** (cada instalação guarda o seu).
- Nome do programa/instalador e ícone: em `package.json` troque `productName`
  e substitua `build/icon.ico`, depois rode `npm run dist` de novo.

## Estrutura
- `app/index.html` — o sistema inteiro (interface + dados).
- `main.js` — abre a janela do programa.
- `build/icon.ico` — ícone do app.
- `package.json` — configuração e scripts de build.
