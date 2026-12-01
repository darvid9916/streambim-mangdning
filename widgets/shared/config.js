// Var arbetsredovisningens registreringar sparas. Fylls i vid driftsättning, se README "Backend".
// api: null → bara i webbläsaren (localStorage), som i prototypen.
//
// För lokal utveckling kan värdena skrivas över utan att ändra filen:
//   localStorage.setItem('arbete-config', JSON.stringify({ api: 'http://localhost:5179', devUser: 'test@lokal' }))
// devUser fungerar bara mot en backend som körs med AUTH_DEV=1 på 127.0.0.1.
const config = {
  api: null,      // t.ex. 'https://arbete.example.se'
  tenantId: '',   // Entra ID: katalogens (tenantens) id
  clientId: '',   // Entra ID: appregistreringens klient-id
  scope: '',      // t.ex. 'api://<clientId>/Registrations.ReadWrite'
  devUser: null,
};
try { Object.assign(config, JSON.parse(localStorage.getItem('arbete-config') ?? '{}')); } catch { /* lagringen avstängd */ }
export default config;
