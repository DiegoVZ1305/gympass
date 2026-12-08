// La aplicación vivía en "/". Los enlaces y accesos guardados (/#access, /#recover=…, /?gym=…)
// siguen funcionando: se envían a /app conservando la consulta y el fragmento.
(() => {
  const secciones = ['', '#demo', '#inicio', '#solucion', '#como-funciona', '#app', '#planes', '#faq', '#contacto'];
  const params = new URLSearchParams(location.search);
  if (location.pathname === '/' && (params.has('gym') || !secciones.includes(location.hash)))
    location.replace('/app' + location.search + location.hash);
})();
