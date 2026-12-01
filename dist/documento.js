// Documentos largos: barra de avance de lectura e índice que sigue al punto
// que se está leyendo. Todo es decoración; sin JS el documento se lee igual.
const avance = document.querySelector('#avance');
const enlaces = [...document.querySelectorAll('.indice a')];
const puntos = enlaces.map((a) => document.querySelector(a.hash)).filter(Boolean);

const marcarAvance = () => {
  const alto = document.documentElement.scrollHeight - innerHeight;
  avance.style.setProperty('--leido', String(alto > 0 ? Math.min(1, Math.max(0, scrollY / alto)) : 0));
};

// El punto activo es el último cuyo título ya pasó por debajo de la cabecera.
const marcarPunto = () => {
  let activo = puntos[0];
  for (const punto of puntos) {
    if (punto.getBoundingClientRect().top <= 140) activo = punto;
  }
  enlaces.forEach((enlace, i) => {
    const suyo = puntos[i] === activo;
    if (suyo) enlace.setAttribute('aria-current', 'true');
    else enlace.removeAttribute('aria-current');
  });
};

let pendiente = false;
const pintar = () => {
  if (pendiente) return;
  pendiente = true;
  requestAnimationFrame(() => { pendiente = false; marcarAvance(); marcarPunto(); });
};

addEventListener('scroll', pintar, { passive: true });
addEventListener('resize', pintar, { passive: true });
pintar();

// En el teléfono el índice ocupa media pantalla: se cierra al elegir un punto
// y arranca plegado, pero en pantallas anchas se queda siempre abierto.
const caja = document.querySelector('.indice-caja');
const anchas = matchMedia('(min-width: 901px)');
const ajustarCaja = () => { caja.open = anchas.matches; };
anchas.addEventListener('change', ajustarCaja);
ajustarCaja();
enlaces.forEach((enlace) => enlace.addEventListener('click', () => {
  if (!anchas.matches) caja.open = false;
}));
