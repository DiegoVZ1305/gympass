// Animaciones ligadas al desplazamiento. Sin JS o con movimiento reducido todo queda visible.
const movimiento = matchMedia('(prefers-reduced-motion: reduce)');
const alCambiarMovimiento = callback => {
  if (typeof movimiento.addEventListener === 'function') movimiento.addEventListener('change', callback);
  else if (typeof movimiento.addListener === 'function') movimiento.addListener(callback);
};
const quieto = () => movimiento.matches;
const cabecera = document.querySelector('#cabecera');
const portada = document.querySelector('.portada');
const palabras = [...document.querySelectorAll('.palabras li')];
const titular = document.querySelector('.titular');
const recorrido = document.querySelector('.recorrido');
const escenas = [...recorrido.querySelectorAll('.escena')];
const pantallas = [...recorrido.querySelectorAll('.pantallas img')];

const limitar = v => Math.min(1, Math.max(0, v));
// El recorrido de una sección es lo que se mueve antes de despegar lo que está pegado.
// Se mide con el elemento pegado y no con innerHeight: en el teléfono la barra del
// navegador aparece y desaparece al desplazar, e innerHeight con ella.
const pegado = new WeakMap();
const avance = e => {
  let ancla = pegado.get(e);
  if (!ancla) pegado.set(e, (ancla = e.querySelector('.fijo') || e.firstElementChild || e));
  return limitar(-e.getBoundingClientRect().top / (e.offsetHeight - ancla.offsetHeight || 1));
};

// El alto real de la cabecera: de él cuelgan los márgenes de las secciones pegadas.
const medirCabecera = () =>
  document.documentElement.style.setProperty('--cabecera', Math.round(cabecera.offsetHeight) + 'px');
medirCabecera();
if ('ResizeObserver' in window) new ResizeObserver(medirCabecera).observe(cabecera);

// Menú plegable del teléfono. La cabecera vuelve a medir una fila y las secciones pegadas,
// que cuelgan de --cabecera, recuperan su sitio.
const boton = document.querySelector('#menu');
const navegacion = document.querySelector('#navegacion');
const plegar = abrir => {
  cabecera.classList.toggle('abierta', abrir);
  boton.setAttribute('aria-expanded', String(abrir));
  boton.setAttribute('aria-label', abrir ? 'Cerrar el menú' : 'Abrir el menú');
};
boton.addEventListener('click', () => plegar(!cabecera.classList.contains('abierta')));
// Al tocar un destino el menú estorba: se cierra antes de que el desplazamiento empiece.
navegacion.addEventListener('click', e => { if (e.target.closest('a')) plegar(false); });
addEventListener('keydown', e => {
  if (e.key !== 'Escape' || !cabecera.classList.contains('abierta')) return;
  plegar(false);
  boton.focus();
});
// Un toque fuera de la cabecera también lo cierra.
addEventListener('pointerdown', e => {
  if (cabecera.classList.contains('abierta') && !cabecera.contains(e.target)) plegar(false);
});
// En computadora la navegación vuelve a la fila: ningún estado del menú debe sobrevivir.
matchMedia('(min-width:861px)').addEventListener('change', e => { if (e.matches) plegar(false); });

let pendiente = false;
const pintar = () => {
  pendiente = false;
  cabecera.classList.toggle('solida', scrollY > 24);
  if (quieto()) return;
  const p = avance(portada);
  const sale = limitar(p / 0.14);
  portada.style.setProperty('--zoom', limitar(p / 0.5));
  portada.style.setProperty('--sale', sale);
  titular.style.visibility = sale === 1 ? 'hidden' : '';
  palabras.forEach((li, i) => {
    const t = (p - 0.14 - i * 0.215) / 0.215;
    const ultima = i === palabras.length - 1;
    const o = t <= 0 ? 0 : limitar(Math.min(t / 0.25, ultima ? 1 : (1 - t) / 0.25));
    li.style.opacity = o;
    li.style.transform = `translateY(${(1 - o) * (t < 0.5 ? 40 : -40)}px)`;
  });
  const actual = Math.min(escenas.length - 1, Math.floor(avance(recorrido) * escenas.length));
  [escenas, pantallas].forEach(lista => lista.forEach((e, i) => e.classList.toggle('activa', i === actual)));
};
const pedir = () => {
  if (!pendiente) { pendiente = true; requestAnimationFrame(pintar); }
};
addEventListener('scroll', pedir, { passive: true });
addEventListener('resize', pedir);
pintar();

let ver;
const activarEntradas = () => {
  if (quieto() || ver || !('IntersectionObserver' in window)) return;
  ver = new IntersectionObserver(lista => lista.forEach(e => {
    if (e.isIntersecting) { e.target.classList.add('visto'); ver.unobserve(e.target); }
  }), { threshold: 0.15 });
  document.querySelectorAll('.bloque h2, .telefono, .plan, blockquote, .panel').forEach(e => {
    e.classList.add('entra');
    ver.observe(e);
  });
};
activarEntradas();

// Preguntas frecuentes: una sola abierta a la vez, con altura animada.
const preguntas = [...document.querySelectorAll('#faq details')];
const animaciones = new Map();
const mover = (caja, abrir) => {
  if (quieto() || !caja.animate) {
    caja.open = abrir;
    return;
  }
  const titulo = caja.querySelector('summary');
  const desde = caja.offsetHeight;
  animaciones.get(caja)?.cancel();
  caja.open = true;
  caja.classList.toggle('cerrando', !abrir);
  const hasta = abrir ? caja.offsetHeight : titulo.offsetHeight + (caja.offsetHeight - caja.clientHeight);
  const animacion = caja.animate({ height: [`${desde}px`, `${hasta}px`] }, { duration: 380, easing: 'cubic-bezier(.16,1,.3,1)' });
  animaciones.set(caja, animacion);
  animacion.onfinish = () => {
    caja.open = abrir;
    caja.classList.remove('cerrando');
  };
};
preguntas.forEach(caja => caja.querySelector('summary').addEventListener('click', evento => {
  evento.preventDefault();
  const abrir = !caja.open || caja.classList.contains('cerrando');
  if (abrir) preguntas.filter(otra => otra !== caja && otra.open).forEach(otra => mover(otra, false));
  mover(caja, abrir);
}));

// La credencial se inclina siguiendo el cursor.
const credencial = document.querySelector('.credencial');
if (!quieto() && matchMedia('(hover: hover)').matches) {
  credencial.addEventListener('pointermove', e => {
    const r = credencial.getBoundingClientRect();
    credencial.style.setProperty('--ry', `${((e.clientX - r.left) / r.width - 0.5) * 18}deg`);
    credencial.style.setProperty('--rx', `${(0.5 - (e.clientY - r.top) / r.height) * 14}deg`);
  });
  credencial.addEventListener('pointerleave', () => credencial.removeAttribute('style'));
}

// En móviles, las barras del navegador cambian el viewport sin disparar siempre un
// resize de window. Repintar también con visualViewport evita que una escena quede
// una fracción atrasada al terminar el gesto de desplazamiento.
if (window.visualViewport) window.visualViewport.addEventListener('resize', pedir);
addEventListener('pageshow', pedir);
addEventListener('load', pedir, { once: true });
alCambiarMovimiento(() => {
  if (quieto()) {
    ver?.disconnect();
    ver = undefined;
    titular.style.visibility = '';
    portada.style.removeProperty('--zoom');
    portada.style.removeProperty('--sale');
    palabras.forEach(li => {
      li.style.removeProperty('opacity');
      li.style.removeProperty('transform');
    });
  } else activarEntradas();
  pedir();
});

// Descargas: la landing pregunta al servidor que instaladores hay publicados. No lleva ninguna
// version escrita, asi que publicar una entrega nueva desde el superadministrador cambia estos
// botones sin tocar la pagina. Si no hay nada, o el servidor no responde, el bloque no aparece.
const descargas = document.getElementById('descargas');
if (descargas) {
  const sistemas = [
    { clave: 'windows', titulo: 'Para Windows', detalle: 'Instalador para la computadora del mostrador' },
    { clave: 'android', titulo: 'Para Android', detalle: 'APK para instalar en el telefono' },
  ];
  const megas = bytes => `${Math.round(bytes / (1024 * 1024))} MB`;
  fetch('/api/downloads', { headers: { Accept: 'application/json' } })
    .then(respuesta => (respuesta.ok ? respuesta.json() : Promise.reject(respuesta.status)))
    .then(publicado => {
      const opciones = sistemas.filter(sistema => publicado[sistema.clave]);
      if (!opciones.length) return;
      document.getElementById('descargas-opciones').append(
        ...opciones.map(({ clave, titulo, detalle }) => {
          const { name, version, bytes } = publicado[clave];
          const enlace = document.createElement('a');
          enlace.className = 'descarga';
          enlace.href = `/descargas/${name}`;
          enlace.setAttribute('download', '');
          enlace.innerHTML =
            `<strong>${titulo}</strong><span>${detalle}</span>` +
            `<em>Version ${version} · ${megas(bytes)}</em>`;
          return enlace;
        }),
      );
      descargas.hidden = false;
      // El bloque aparece tarde: quien llega desde el aviso de la app necesita que se le lleve hasta el.
      if (location.hash === '#descargas') descargas.scrollIntoView();
    })
    .catch(() => {});
}
