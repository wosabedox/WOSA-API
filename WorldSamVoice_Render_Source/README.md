# WorldSamVoice – Render WebSocket Relay

Ein selbst gehosteter Minecraft-WebSocket-Endpunkt für die bestehende WorldSamVoice-Website. Die Minecraft-Welt wird über diesen Dienst an den vorhandenen Cloudflare-Worker weitergeleitet. Die Website, Room- und Admin-Codes, Spielerbestätigung, Voicechat-Signalisierung und Admin-Einstellungen bleiben unverändert. Kein lokaler Server und kein Node.js auf dem eigenen PC erforderlich.

## Render-Deployment

1. ZIP entpacken und alle enthaltenen Dateien in ein GitHub-Repository hochladen (auch render.yaml, package.json und package-lock.json). Keine Zugangsdaten ins Repository laden.
2. In Render: New → Web Service, GitHub-Repository auswählen. Alternativ New → Blueprint mit render.yaml.
3. Runtime: Node. Plan: Free. Build Command: npm ci. Start Command: npm start. Health Check Path: /health.
4. Deploy starten. Render weist PORT automatisch zu (standardmäßig intern 10000). Der Server bindet an 0.0.0.0.
5. Die Render-URL öffnen, etwa https://DEIN-SERVICE.onrender.com/health. Erst wenn {"service":"WorldSamVoice Remote","ready":true} erscheint, mit Minecraft testen.

## Minecraft verbinden

1. https://worldsamvoice.granite-cuticle.workers.dev/ als Admin öffnen.
2. In „Alternative: Einmal-Adresse“ auf „Direkten Befehl erstellen“ klicken.
3. Im erzeugten Befehl nur die Cloudflare-Adresse durch die tatsächliche Render-Adresse ersetzen. Den Pfad /m/… unverändert übernehmen; der Code läuft nach zwei Minuten ab.
4. Auf Render unbedingt **wss://** verwenden. Beispielsweise:

   /wsserver wss://DEIN-SERVICE.onrender.com/m/DEIN-EINMAL-CODE

5. Im WorldSamVoice-Adminpanel sollte Minecraft verbunden angezeigt werden. Spieler bestätigen sich danach im Minecraft-Chat mit ihrem jeweiligen Website-Code wie bisher.

## Wichtige Einschränkung

Render ist KEIN öffentlicher roher TCP-Port wie bei einem klassischen Node.js-Host. Render leitet HTTP/HTTPS und WebSocket-Traffic über seinen Proxy weiter; PORT 10000 ist nicht direkt öffentlich erreichbar. ws:// kann mit einer 301-Umleitung scheitern, deshalb wss:// verwenden. Ob der Minecraft-Client diese Verbindung akzeptiert, ist noch nicht live getestet. Wenn Minecraft ausschließlich ws:// akzeptiert, ist ein Host mit echtem öffentlichem TCP-Port erforderlich. Für Render Free kann der erste Zugriff nach 15 Minuten Leerlauf ungefähr eine Minute dauern. Immer zunächst /health öffnen, dann einen frischen Einmal-Code generieren.

Docs: https://render.com/docs/websocket
https://render.com/docs/web-services
https://render.com/docs/free

## Logmeldungen

- minecraft-handshake-accepted: Minecraft (oder ein Testclient) hat den Relay-WebSocket geöffnet.
- cloudflare-handshake-accepted: Verbindung zum bestehenden WorldSamVoice-Worker wurde aufgebaut.
- minecraft-ticket-format-or-expiry-rejected: Format ungültig oder Ablaufdatum erreicht.
- cloudflare-rejected-403: Worker hat den Code abgelehnt (ungültig, abgelaufen oder bereits genutzt).
- minecraft-invalid-websocket-handshake: ungültiger WebSocket-Handshake.
- minecraft-rate-limit-rejected: zu viele Verbindungsversuche.
- cloudflare-timeout: Cloudflare-Verbindung nicht rechtzeitig aufgebaut.
- minecraft-closed: Minecraft hat den WebSocket geschlossen.
- cloudflare-closed: Worker hat den WebSocket geschlossen.

Wenn /health funktioniert und beim Minecraft-Versuch keinerlei Meldung erscheint, hat der Versuch wahrscheinlich den Relay-Prozess nicht erreicht (z.B. Client, Provider-Proxy oder Netzwerk). Die Logs enthalten keine Chatnachrichten, Einmalcodes oder Spielerpositionen. Personen mit Zugriff auf die Hosting-Infrastruktur könnten allerdings die Verbindungsdaten einsehen. Die Einmal-Codes sind kurzlebig und werden weiterhin vom Cloudflare-Worker sicher geprüft.

## Technik

Der Relay akzeptiert nur passend formatierte, kurzlebige /m/-Tokens, leitet sie ausschließlich an den fest eingestellten WorldSamVoice-Worker weiter, und vertraut erst der Prüfung des Workers. Er begrenzt Verbindungen, Nachrichtengröße und Puffer. Er leitet keine Mikrofonaufnahmen weiter: Diese nutzen weiterhin das bestehende Voice-System. Der Hoster verarbeitet die weitergeleiteten Minecraft-Daten. Der Relay benötigt keine dauerhaften Zugangsdaten. Das aktuelle Voicechat-System unterstützt bis zu 50 Website-Spieler; dieser Relay benötigt nur die Minecraft-Hostverbindung.

## Lokale Tests (optional)

npm ci
npm test

Nur für Entwickler zum lokalen Testen, nicht notwendig für die Render-Nutzung. Die automatisierten Tests nutzen einen simulierten Upstream; sie beweisen keine Kompatibilität mit dem echten Minecraft-Client.

Sourcecode: server.mjs. Abhängigkeit: ws (MIT); durch npm ci installiert.
