# StreamBIM-widgetar: Cables och Platsvy

Statiska filer, inget byggsteg.

- `index.html` (roten) är widgeten **Cables**, som StreamBIM:s widget pekar på. Den läser projektets id och öppnar Platsvy i en ny flik. Det är en kopia av `widgets/kablar/index.html` med sökvägar från roten. Ändras den ena ska den andra göras om. Ingen vidarebefordran, eftersom StreamBIM:s anslutning inte klarar att ramen byter adress.
- `app/` är **Platsvy** med **Kablar**: arbetslistan per central och grupp, märkpennan och EL-ritningen som underlag.
- `widgets/` innehåller Cables, Work log, Filter, Room och Object info samt delad kod och StreamBIM:s widgetbibliotek (`widgets/vendor/`, MIT).
- `app/vendor/pdfjs/` är pdf.js 4.10.38 (Apache-2.0).
