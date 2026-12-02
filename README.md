# StreamBIM-widgetar: Kablar och Platsvy

Statiska filer, inget byggsteg.

- `index.html` (roten) är **Kablar som widget**, och det är dit StreamBIM:s widget pekar. Den är en kopia av `app/index.html` med `<base href="./app/">`. Inne i StreamBIM ansluter den till StreamBIM runt omkring (`connectToParent`), så användarens inloggning och 3D-vy gäller. Den visar ritningen med Kablar och öppnar ingen ny flik. Öppnad direkt i webbläsaren fungerar den som Platsvy. Rotsidan har ingen vidarebefordran, eftersom StreamBIM:s anslutning inte klarar att ramen byter adress.
- `app/` är **Platsvy** med **Kablar** (egen flik med inbäddad StreamBIM; samma fil som rotsidan): arbetslistan per central och grupp, märkpennan och EL-ritningen som underlag.
- `widgets/` innehåller Cables, Work log, Filter, Room och Object info samt delad kod och StreamBIM:s widgetbibliotek (`widgets/vendor/`, MIT).
- `app/vendor/pdfjs/` är pdf.js 4.10.38 (Apache-2.0).
